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
