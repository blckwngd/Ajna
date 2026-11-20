// ArucoPose — pure geometry between the ArUco detector/POSIT and the scene.
// No DOM, no Babylon: everything here runs in node tests.
//
// Frames:
//   • Detector: pixels of the processing image, origin top-left, y down.
//   • POSIT (js-aruco2): camera looks along +z, x right, y up; translation in
//     the model unit (we pass millimetres); rotation maps model → camera.
//     A frontal tag yields R ≈ I, so the model's +z points AWAY from the
//     camera and the tag's FACING normal is the model's −z.
//   • Scene camera (Babylon, right-handed): x right, y up, −z forward. Same as
//     POSIT with z negated.
//   • Scene local: x east, y up, z north; heading in degrees clockwise from
//     north is the direction an object (and a tag with identity pose) faces.

/** Detector corners → POSIT image points (centred, y up). */
export function centerCorners(corners, w, h) {
  return corners.map(c => ({ x: c.x - w / 2, y: h / 2 - c.y }))
}

/** Mean edge length of a quad in pixels. */
export function sideOf(corners) {
  let s = 0
  for (let i = 0; i < 4; i++) { const a = corners[i], b = corners[(i + 1) % 4]; s += Math.hypot(a.x - b.x, a.y - b.y) }
  return s / 4
}

/**
 * Focal length (px of the processing image) from the engine's projection
 * matrix (column-major, Babylon layout): m[0] = 2·fx/W, m[5] = 2·fy/H.
 * The processing image is the canvas scaled uniformly, so fx scales with procW.
 */
export function focalFromIntrinsics(m, procW, procH) {
  if (!m || !Number.isFinite(m[0]) || Math.abs(m[0]) < 1e-4) return null
  const fx = Math.abs(m[0]) * procW / 2
  const fy = Number.isFinite(m[5]) && Math.abs(m[5]) > 1e-4 ? Math.abs(m[5]) * procH / 2 : fx
  return (fx + fy) / 2
}

/** Focal length (px) from the stored f/long-edge ratio. */
export function focalFromNorm(fn, procW, procH) {
  return fn * Math.max(procW, procH)
}

/** POSIT translation (mm) → camera→tag vector in metres, scene camera frame. */
export function relCamFromPosit(t) {
  return { x: t[0] / 1000, y: t[1] / 1000, z: -t[2] / 1000 }
}

/** The tag's facing normal (towards the viewer) in the scene camera frame. */
export function facingNormalCam(R) {
  // model −z in POSIT camera coords = −(R02, R12, R22); then negate z for the scene frame
  return { x: -R[0][2], y: -R[1][2], z: R[2][2] }
}

/** Distance camera→tag in metres from a POSIT translation. */
export function distanceM(t) {
  return Math.hypot(t[0], t[1], t[2]) / 1000
}

/**
 * Offset of a tag with `pose` from its object's position, in scene local
 * metres, given the object's heading (deg, clockwise from north). Identity
 * pose → zero. Rotation parts of the pose do not move the tag's origin.
 */
export function tagOffsetLocal(pose, headingDeg) {
  if (!pose || (!pose.x && !pose.y && !pose.z)) return { x: 0, y: 0, z: 0 }
  const h = (headingDeg || 0) * Math.PI / 180
  const facing = { x: Math.sin(h), z: Math.cos(h) }          // the way the object faces
  const right = { x: Math.cos(h), z: -Math.sin(h) }          // viewer's right when looking at the face
  return {
    x: right.x * pose.x + facing.x * pose.z,
    y: pose.y,
    z: right.z * pose.x + facing.z * pose.z,
  }
}

/**
 * Yaw (rad) of a facing direction in the geo frame, following MarkerTracking:
 * rotation.y = −headingDeg. `sign` and `offsetDeg` are the runtime knobs.
 */
export function geoYaw(headingDeg, sign = 1, offsetDeg = 0) {
  return -(headingDeg || 0) * Math.PI / 180 * sign + offsetDeg * Math.PI / 180
}

/** Yaw (rad) of a direction vector in a y-up frame: atan2(x, z). */
export function yawOf(v) {
  return Math.atan2(v.x, v.z)
}

/**
 * How often to run the detector so that it costs at most `budgetMs` per
 * rendered frame on average: run every Nth frame.
 */
export function strideFor(costMs, budgetMs) {
  if (!(costMs > 0) || !(budgetMs > 0)) return 1
  return Math.max(1, Math.min(30, Math.ceil(costMs / budgetMs)))
}

// ── Pose refinement ────────────────────────────────────────────────────────
// POSIT's two planar solutions are coarse on small, noisy tags (measured: a
// mixed 15°/15° tilt came back as 30° yaw and no pitch). A few Gauss-Newton
// steps on the reprojection error of the four corners, started from each
// POSIT solution, give accurate poses and a true pixel error to choose by.
// Frames as in POSIT: model x right, y up, z away; camera z forward (LH).

function rodrigues(w) {
  const th = Math.hypot(w[0], w[1], w[2])
  if (th < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const k = [w[0] / th, w[1] / th, w[2] / th], c = Math.cos(th), s = Math.sin(th), v = 1 - c
  return [
    [c + k[0] * k[0] * v, k[0] * k[1] * v - k[2] * s, k[0] * k[2] * v + k[1] * s],
    [k[1] * k[0] * v + k[2] * s, c + k[1] * k[1] * v, k[1] * k[2] * v - k[0] * s],
    [k[2] * k[0] * v - k[1] * s, k[2] * k[1] * v + k[0] * s, c + k[2] * k[2] * v],
  ]
}
const mul3 = (A, B) => A.map((r, i) => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]))

function project(R, t, X, f) {
  const x = R[0][0] * X[0] + R[0][1] * X[1] + R[0][2] * X[2] + t[0]
  const y = R[1][0] * X[0] + R[1][1] * X[1] + R[1][2] * X[2] + t[1]
  const z = R[2][0] * X[0] + R[2][1] * X[1] + R[2][2] * X[2] + t[2]
  return [f * x / z, f * y / z]
}

/** Model corners of a tag with edge `sizeMm`: TL, TR, BR, BL (y up, z = 0). */
export function tagModel(sizeMm) {
  const h = sizeMm / 2
  return [[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]]
}

/** RMS reprojection error (px) of a pose for centred, y-up corners. */
export function reprojectionRms(R, t, corners, sizeMm, f) {
  const M = tagModel(sizeMm)
  let s = 0
  for (let i = 0; i < 4; i++) { const p = project(R, t, M[i], f); s += (p[0] - corners[i].x) ** 2 + (p[1] - corners[i].y) ** 2 }
  return Math.sqrt(s / 4)
}

// solve A x = b (6×6) by Gaussian elimination with partial pivoting
function solve6(A, b) {
  const n = 6, M = A.map((r, i) => [...r, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    if (Math.abs(M[p][c]) < 1e-12) return null
    ;[M[c], M[p]] = [M[p], M[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const k = M[r][c] / M[c][c]
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]
    }
  }
  return M.map((r, i) => r[n] / r[i])
}

/**
 * Refine a pose (R: model→camera, t in model units) on the four centred,
 * y-up corners — Levenberg-Marquardt with adaptive damping. Plain Gauss-Newton
 * stopped at the first non-improving step and left a third of the near-field
 * tilts in a bad minimum (21 of 60 synthetic cases, 2–4 px error).
 * Returns { R, t, rms, iterations }.
 */
export function refinePose(R0, t0, corners, sizeMm, f, { iterations = 40, damping = 1e-2 } = {}) {
  const M = tagModel(sizeMm)
  let R = R0.map(r => r.slice()), t = t0.slice()
  const residual = (Rr, tt) => { const out = []; for (let i = 0; i < 4; i++) { const p = project(Rr, tt, M[i], f); out.push(p[0] - corners[i].x, p[1] - corners[i].y) } return out }
  const rmsOf = (r) => Math.sqrt(r.reduce((a, v) => a + v * v, 0) / 4)
  let r0 = residual(R, t), rms = rmsOf(r0)
  let lambda = damping, it = 0
  for (; it < iterations; it++) {
    const J = Array.from({ length: 8 }, () => new Array(6).fill(0))
    const eps = 1e-4, epsT = Math.max(1e-2, 1e-4 * Math.abs(t[2]))
    for (let k = 0; k < 6; k++) {
      let Rk = R, tk = t
      if (k < 3) { const w = [0, 0, 0]; w[k] = eps; Rk = mul3(rodrigues(w), R) } else { tk = t.slice(); tk[k - 3] += epsT }
      const rk = residual(Rk, tk)
      for (let i = 0; i < 8; i++) J[i][k] = (rk[i] - r0[i]) / (k < 3 ? eps : epsT)
    }
    const A = Array.from({ length: 6 }, () => new Array(6).fill(0)), b = new Array(6).fill(0)
    for (let i = 0; i < 8; i++) for (let a = 0; a < 6; a++) { b[a] -= J[i][a] * r0[i]; for (let c = 0; c < 6; c++) A[a][c] += J[i][a] * J[i][c] }
    let accepted = false
    for (let tries = 0; tries < 8; tries++) {
      const Ad = A.map((row, a) => row.map((v, c) => a === c ? v * (1 + lambda) + 1e-9 : v))
      const d = solve6(Ad, b)
      if (!d) { lambda *= 10; continue }
      const Rn = mul3(rodrigues([d[0], d[1], d[2]]), R), tn = [t[0] + d[3], t[1] + d[4], t[2] + d[5]]
      if (!(tn[2] > 0)) { lambda *= 10; continue }          // model must stay in front of the camera
      const rn = residual(Rn, tn), rmsN = rmsOf(rn)
      if (rmsN < rms) {
        const gain = rms - rmsN
        R = Rn; t = tn; r0 = rn; rms = rmsN
        lambda = Math.max(lambda / 3, 1e-7)
        accepted = true
        if (gain < 1e-6 || rms < 1e-6) { it++; return { R, t, rms, iterations: it } }
        break
      }
      lambda *= 10
    }
    if (!accepted) break
  }
  return { R, t, rms, iterations: it }
}

/**
 * Planar pose of a tag from its four centred, y-up corners: several starts
 * (both POSIT solutions, a frontal guess at the apparent distance and four
 * tilted guesses) refined by LM, the best by reprojection error. When two
 * distinct minima are closer than `ambiguousPx`, the one whose facing normal
 * continues `prevNormal` wins (planar pose ambiguity).
 * @returns {{R, t, rms, rmsAlt, flipped, starts}}
 */
export function solvePlanarPose(corners, sizeMm, f, posit, { prevNormal = null, ambiguousPx = 0.3 } = {}) {
  const starts = []
  const p = posit ? posit.pose(corners) : null
  if (p && p.bestTranslation) starts.push([p.bestRotation, p.bestTranslation])
  if (p && p.alternativeRotation && p.alternativeTranslation) starts.push([p.alternativeRotation, p.alternativeTranslation])
  // frontal guess from the centroid and apparent size, plus four tilted guesses
  let cx = 0, cy = 0; for (const c of corners) { cx += c.x / 4; cy += c.y / 4 }
  const side = sideOf(corners), z = f * sizeMm / Math.max(side, 1e-3)
  const tf = [cx * z / f, cy * z / f, z]
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  starts.push([I, tf])
  const a = 25 * Math.PI / 180
  for (const w of [[a, 0, 0], [-a, 0, 0], [0, a, 0], [0, -a, 0]]) starts.push([rodrigues(w), tf])
  const sols = []
  for (const [R0, t0] of starts) {
    const r = refinePose(R0, t0, corners, sizeMm, f)
    if (!Number.isFinite(r.rms)) continue
    const n = facingNormalCam(r.R)
    // merge with an existing minimum when the normals agree
    const same = sols.find(s => s.n.x * n.x + s.n.y * n.y + s.n.z * n.z > 0.995 && Math.abs(s.rms - r.rms) < 0.05)
    if (same) continue
    sols.push({ ...r, n })
  }
  sols.sort((x, y) => x.rms - y.rms)
  let pick = sols[0], flipped = false
  if (sols.length > 1 && prevNormal && Math.abs(sols[1].rms - sols[0].rms) <= ambiguousPx) {
    const d0 = sols[0].n.x * prevNormal.x + sols[0].n.y * prevNormal.y + sols[0].n.z * prevNormal.z
    const d1 = sols[1].n.x * prevNormal.x + sols[1].n.y * prevNormal.y + sols[1].n.z * prevNormal.z
    if (d1 > d0 + 0.02) { pick = sols[1]; flipped = true }
  }
  return { R: pick.R, t: pick.t, rms: pick.rms, rmsAlt: sols[1] ? sols[1].rms : null, flipped, starts: starts.length, minima: sols.length }
}
