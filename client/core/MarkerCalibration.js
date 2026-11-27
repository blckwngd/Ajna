// MarkerCalibration — focal length of the camera from the printed tag sheet,
// no tape measure. Client twin of client/poc/marker/calib.js (measured there).
//
// Idea (Zhang 2000): a planar board with known layout seen under perspective
// gives a homography H = λ·K·[r1 r2 t]. With K = diag(f, f, 1) and the
// principal point at the image centre, r1 ⟂ r2 and |r1| = |r2| are two linear
// equations in u = 1/f². Both vanish for a fronto-parallel view (h31 = h32 = 0),
// so only tilted views carry information — the estimator reports the tilt.
//
// The estimate does not depend on the physical size of the board (the
// equations are homogeneous in the board coordinates), so a wrong print scale
// cannot spoil f. The result is kept as f divided by the LONG edge of the
// processing image, which makes it valid for any processing size and both
// orientations.
//
// The null vector of the DLT system comes from the smallest eigenvector of AᵀA
// (Jacobi rotations on the 9×9 symmetric matrix) — not from the vendored SVD,
// whose 1-based port reads past the last row for rank-deficient input (an
// exactly determined four-point homography throws).

export const FN_KEY = 'ajna.aruco.fn'
// The focal length belongs to ONE lens. Measured on the Fairphone 5 (camera
// service, 27.11.2026): main camera f 5.56 mm on an 8.19 mm sensor → f/edge
// 0.68, ultra-wide 2.19 mm on 5.73 mm → 0.38. A value for one lens makes every
// distance of the other wrong by nearly 2×, so a calibration is stored per
// camera, keyed by the track label ("camera 0, facing back" — it outlives a
// cleared deviceId). `FN_KEY` keeps the last result for callers that do not
// know their camera (the engine's own stream).
export const FN_BY_CAMERA_KEY = 'ajna.aruco.fn_by_camera'
// Typical phone main camera (~65° horizontal field of view): the fallback when
// nobody calibrated yet. Distances then carry the same relative error as f.
export const DEFAULT_FN = 0.78

const validFn = v => v > 0.2 && v < 5
function fnByCamera(storage) {
  try { const m = JSON.parse(storage?.getItem(FN_BY_CAMERA_KEY) || '{}'); return m && typeof m === 'object' ? m : {} } catch { return {} }
}
/** The key a camera is calibrated under: the label of the video's track. */
export function cameraKeyOf(video) {
  try { return video?.srcObject?.getVideoTracks?.()[0]?.label || null } catch { return null }
}
/**
 * @param {string|null} [camera] with a camera key only that camera's own calibration counts
 * @returns {{fn:number, calibrated:boolean, camera:string|null}}
 */
export function focalNorm(storage = globalThis.localStorage, camera = null) {
  try {
    const v = parseFloat(camera ? fnByCamera(storage)[camera] : storage?.getItem(FN_KEY))
    if (validFn(v)) return { fn: v, calibrated: true, camera }
  } catch {}
  return { fn: DEFAULT_FN, calibrated: false, camera }
}
export function saveFocalNorm(fn, storage = globalThis.localStorage, camera = null) {
  try {
    const v = Number(fn).toFixed(4)
    storage?.setItem(FN_KEY, v)
    if (camera) storage?.setItem(FN_BY_CAMERA_KEY, JSON.stringify({ ...fnByCamera(storage), [camera]: +v }))
    return true
  } catch { return false }
}
export function clearFocalNorm(storage = globalThis.localStorage, camera = null) {
  try {
    storage?.removeItem(FN_KEY)
    if (!camera) { storage?.removeItem(FN_BY_CAMERA_KEY); return }
    const m = fnByCamera(storage); delete m[camera]
    Object.keys(m).length ? storage?.setItem(FN_BY_CAMERA_KEY, JSON.stringify(m)) : storage?.removeItem(FN_BY_CAMERA_KEY)
  } catch {}
}

// Hartley normalisation: centre and scale so the mean distance is √2.
function normalise(pts) {
  const n = pts.length
  let cx = 0, cy = 0
  for (const p of pts) { cx += p.x; cy += p.y }
  cx /= n; cy /= n
  let d = 0
  for (const p of pts) d += Math.hypot(p.x - cx, p.y - cy)
  const s = Math.SQRT2 / (d / n || 1)
  return { pts: pts.map(p => ({ x: s * (p.x - cx), y: s * (p.y - cy) })), T: [[s, 0, -s * cx], [0, s, -s * cy], [0, 0, 1]] }
}

function mul3(A, B) {
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j]
  return C
}

function inv3(M) {
  const [a, b, c] = M[0], [d, e, f] = M[1], [g, h, i] = M[2]
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g
  const det = a * A + b * B + c * C
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ]
}

// AᵀA of an m×9 matrix.
function gram(A) {
  const G = Array.from({ length: 9 }, () => new Array(9).fill(0))
  for (const row of A) for (let i = 0; i < 9; i++) { const ri = row[i]; if (ri) for (let j = i; j < 9; j++) G[i][j] += ri * row[j] }
  for (let i = 0; i < 9; i++) for (let j = 0; j < i; j++) G[i][j] = G[j][i]
  return G
}

// Eigenvector of the smallest eigenvalue of a symmetric matrix (cyclic Jacobi).
export function smallestEigenvector(S) {
  const n = S.length
  const A = S.map(r => r.slice())
  const V = Array.from({ length: n }, (_, i) => { const r = new Array(n).fill(0); r[i] = 1; return r })
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p][q] * A[p][q]
    if (off < 1e-24) break
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(A[p][q]) < 1e-300) continue
      const theta = (A[q][q] - A[p][p]) / (2 * A[p][q])
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < n; k++) {
        const akp = A[k][p], akq = A[k][q]
        A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq
      }
      for (let k = 0; k < n; k++) {
        const apk = A[p][k], aqk = A[q][k]
        A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk
      }
      for (let k = 0; k < n; k++) {
        const vkp = V[k][p], vkq = V[k][q]
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq
      }
    }
  }
  let best = 0
  for (let i = 1; i < n; i++) if (A[i][i] < A[best][best]) best = i
  const v = V.map(r => r[best])
  return v.every(Number.isFinite) ? v : null
}

export function applyHomography(H, p) {
  const w = H[2][0] * p.x + H[2][1] * p.y + H[2][2]
  return { x: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / w, y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / w }
}

/** DLT: src (board, mm) → dst (image, px). ≥ 4 points. 3×3 with unit Frobenius norm, or null. */
export function homography(src, dst) {
  const n = src.length
  if (n < 4 || dst.length !== n) return null
  const S = normalise(src), D = normalise(dst)
  const A = []
  for (let i = 0; i < n; i++) {
    const { x: X, y: Y } = S.pts[i], { x, y } = D.pts[i]
    A.push([-X, -Y, -1, 0, 0, 0, x * X, x * Y, x])
    A.push([0, 0, 0, -X, -Y, -1, y * X, y * Y, y])
  }
  const h = smallestEigenvector(gram(A))
  if (!h) return null
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]]
  const H = mul3(mul3(inv3(D.T), Hn), S.T)
  let norm = 0
  for (const row of H) for (const x of row) norm += x * x
  norm = Math.sqrt(norm)
  if (!(norm > 0)) return null
  const sign = H[2][2] < 0 ? -1 : 1
  return H.map(row => row.map(x => sign * x / norm))
}

export function rmsError(H, src, dst) {
  let s = 0
  for (let i = 0; i < src.length; i++) { const p = applyHomography(H, src[i]); s += (p.x - dst[i].x) ** 2 + (p.y - dst[i].y) ** 2 }
  return Math.sqrt(s / src.length)
}

// The two Zhang constraints as a·u + b = 0 with u = 1/f² (centred pixel coordinates).
export function constraints(H) {
  const h11 = H[0][0], h12 = H[0][1], h21 = H[1][0], h22 = H[1][1], h31 = H[2][0], h32 = H[2][1]
  return [
    { a: h11 * h12 + h21 * h22, b: h31 * h32 },
    { a: h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22, b: h31 * h31 - h32 * h32 },
  ]
}

/** Tilt of the board against the optical axis for a (provisional) f, in degrees. */
export function tiltDeg(H, f) {
  const r1 = [H[0][0] / f, H[1][0] / f, H[2][0]], r2 = [H[0][1] / f, H[1][1] / f, H[2][1]]
  const n1 = Math.hypot(...r1), n2 = Math.hypot(...r2)
  const a = r1.map(x => x / n1), b = r2.map(x => x / n2)
  const r3z = a[0] * b[1] - a[1] * b[0]
  return Math.acos(Math.min(1, Math.abs(r3z))) * 180 / Math.PI
}

/**
 * Accumulates frames of the calibration sheet. add() takes matched board (mm)
 * and CENTRED image points (px, y down) and returns a frame report
 * { ok, why?, rms, tilt, fFrame }. f() is the least-squares estimate over all
 * accepted frames, median()/spread() the robust per-frame statistics.
 */
export class Estimator {
  constructor({ minTilt = 20, maxRms = 3, provisionalF = 640 } = {}) {
    this.minTilt = minTilt; this.maxRms = maxRms; this.provisionalF = provisionalF
    this.reset()
  }
  reset() {
    this.sumAB = 0; this.sumAA = 0; this.perFrame = []; this.frames = 0
    this.rejected = { tilt: 0, rms: 0, points: 0 }
    this.last = null
  }
  add(src, dst) {
    this.frames++
    if (src.length < 8) { this.rejected.points++; return (this.last = { ok: false, why: 'points' }) }
    const H = homography(src, dst)
    if (!H) { this.rejected.points++; return (this.last = { ok: false, why: 'points' }) }
    const rms = rmsError(H, src, dst)
    const tilt = tiltDeg(H, this.f() || this.provisionalF)
    const [c1, c2] = constraints(H)
    const u = -(c1.a * c1.b + c2.a * c2.b) / (c1.a * c1.a + c2.a * c2.a)
    const fFrame = u > 0 ? 1 / Math.sqrt(u) : NaN
    const report = { ok: true, H, rms, tilt, fFrame }
    if (rms > this.maxRms) { this.rejected.rms++; report.ok = false; report.why = 'rms' }
    else if (tilt < this.minTilt) { this.rejected.tilt++; report.ok = false; report.why = 'tilt' }
    if (report.ok) {
      this.sumAB += c1.a * c1.b + c2.a * c2.b
      this.sumAA += c1.a * c1.a + c2.a * c2.a
      if (Number.isFinite(fFrame)) this.perFrame.push(fFrame)
    }
    return (this.last = report)
  }
  f() {
    if (!this.sumAA) return null
    const u = -this.sumAB / this.sumAA
    return u > 0 ? 1 / Math.sqrt(u) : null
  }
  median() {
    const s = [...this.perFrame].sort((a, b) => a - b)
    return s.length ? s[Math.floor(s.length / 2)] : null
  }
  spread() {   // median absolute deviation scaled to σ
    const m = this.median()
    if (m == null) return null
    const d = this.perFrame.map(x => Math.abs(x - m)).sort((a, b) => a - b)
    return 1.4826 * d[Math.floor(d.length / 2)]
  }
  accepted() { return this.perFrame.length }
}

/**
 * One calibration frame from detected markers: matches the sheet layout, tries
 * the four cyclic corner orders (the detector should start top-left; the one
 * with the smallest reprojection error wins) and feeds the estimator.
 * @param {Estimator} est
 * @param {{byId:Map}} sheet   from sheetLayout()
 * @param {Array<{id:number, corners:{x:number,y:number}[]}>} markers  detector output (px, y down)
 * @param {number} w  @param {number} h  processing image size
 * @returns {{report:object, shift:number, known:number}}
 */
export function calibrateFrame(est, sheet, markers, w, h) {
  const known = markers.filter(m => sheet.byId.has(m.id))
  if (known.length < 2) { est.last = { ok: false, why: 'points' }; return { report: est.last, shift: 0, known: known.length } }
  let best = null
  for (let shift = 0; shift < 4; shift++) {
    const src = [], dst = []
    for (const m of known) {
      const tag = sheet.byId.get(m.id)
      for (let i = 0; i < 4; i++) { src.push(tag.corners[i]); const c = m.corners[(i + shift) % 4]; dst.push({ x: c.x - w / 2, y: c.y - h / 2 }) }
    }
    const H = homography(src, dst)
    const rms = H ? rmsError(H, src, dst) : Infinity
    if (!best || rms < best.rms) best = { shift, rms, src, dst }
  }
  return { report: est.add(best.src, best.dst), shift: best.shift, known: known.length }
}
