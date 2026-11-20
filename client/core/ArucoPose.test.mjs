// Tests for client/core/ArucoPose.js — the geometry between POSIT and the
// scene, checked against the real POSIT of the vendored js-aruco2.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { centerCorners, sideOf, focalFromIntrinsics, focalFromNorm, relCamFromPosit, facingNormalCam,
  distanceM, tagOffsetLocal, geoYaw, yawOf, strideFor, refinePose, reprojectionRms, tagModel, solvePlanarPose } from './ArucoPose.js'
import { POS } from './vendor/js-aruco2/index.js'

const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, msg || `${a} ≈ ${b}`)

test('detector corners become centred, y-up POSIT points', () => {
  const pts = centerCorners([{ x: 320, y: 180 }, { x: 0, y: 0 }], 640, 360)
  assert.deepEqual(pts, [{ x: 0, y: 0 }, { x: -320, y: 180 }])
  near(sideOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), 10)
})

test('focal length from the engine projection or the stored ratio', () => {
  // m[0] = 2·fx/W → fx = m[0]·W/2; processing image 640 wide: f = 1.5·640/2 = 480
  const m = new Array(16).fill(0); m[0] = 1.5; m[5] = 1.5 * 640 / 360
  near(focalFromIntrinsics(m, 640, 360), 480, 1e-9)
  assert.equal(focalFromIntrinsics(null, 640, 360), null)
  assert.equal(focalFromIntrinsics([0, 0, 0, 0, 0, 0], 640, 360), null)
  near(focalFromNorm(0.774, 360, 640), 0.774 * 640)   // long edge, portrait too
})

test('POSIT: a frontal tag is straight ahead and faces the camera (+z in the scene frame)', () => {
  const posit = new POS.Posit(60, 700)
  const r = posit.pose([{ x: -50, y: 50 }, { x: 50, y: 50 }, { x: 50, y: -50 }, { x: -50, y: -50 }])
  const rel = relCamFromPosit(r.bestTranslation)
  near(rel.x, 0, 1e-6); near(rel.y, 0, 1e-6)
  near(rel.z, -0.42, 1e-6, 'tag 0.42 m in front = −z in the scene camera frame')
  near(distanceM(r.bestTranslation), 0.42, 1e-6)
  const n = facingNormalCam(r.bestRotation)
  near(n.z, 1, 1e-6, 'facing normal points at the camera')
})

test('POSIT: a tag to the right and above the centre has +x/+y; a yawed tag faces sideways', () => {
  const posit = new POS.Posit(60, 700)
  const r = posit.pose([{ x: 150, y: 150 }, { x: 250, y: 150 }, { x: 250, y: 50 }, { x: 150, y: 50 }])
  const rel = relCamFromPosit(r.bestTranslation)
  assert.ok(rel.x > 0.1 && rel.y > 0.05, JSON.stringify(rel))
  // square yawed 30° about y, right edge farther away → its face turns to the right (+x)
  const yaw = Math.PI / 6, f = 700, s = 30
  const P = [[-s, s], [s, s], [s, -s], [-s, -s]].map(([x, y]) => { const X = x * Math.cos(yaw), Z = 700 + x * Math.sin(yaw); return { x: f * X / Z, y: f * y / Z } })
  const n = facingNormalCam(posit.pose(P).bestRotation)
  near(n.x, Math.sin(yaw), 0.02); near(n.z, Math.cos(yaw), 0.02)
})

test('tag offset in the object frame follows the heading', () => {
  assert.deepEqual(tagOffsetLocal({ x: 0, y: 0, z: 0 }, 123), { x: 0, y: 0, z: 0 })
  // object faces north (heading 0): the tag's right is east, up is up, out of the face is north
  let o = tagOffsetLocal({ x: 1, y: 2, z: 3 }, 0)
  near(o.x, 1); near(o.y, 2); near(o.z, 3)
  // object faces east (heading 90): right is south (−z), out of the face is east (+x)
  o = tagOffsetLocal({ x: 1, y: 0, z: 0 }, 90)
  near(o.x, 0); near(o.z, -1)
  o = tagOffsetLocal({ x: 0, y: 0, z: 1 }, 90)
  near(o.x, 1); near(o.z, 0)
})

test('yaw helpers', () => {
  near(geoYaw(90), -Math.PI / 2)
  near(geoYaw(90, -1, 10), Math.PI / 2 + 10 * Math.PI / 180)
  near(yawOf({ x: 1, y: 0, z: 0 }), Math.PI / 2)
  near(yawOf({ x: 0, y: 0, z: 1 }), 0)
})

test('stride keeps the detector within its budget', () => {
  assert.equal(strideFor(11, 8), 2)
  assert.equal(strideFor(51, 8), 7)
  assert.equal(strideFor(4, 8), 1)
  assert.equal(strideFor(0, 8), 1)
  assert.equal(strideFor(1000, 8), 30)
})

// Synthetic tag: edge 60 mm at 0.5 m, f = 500 px (the phone), tilted by pitch/yaw, corners with noise.
function synth(pitchDeg, yawDeg, noisePx, seed = 3) {
  let s = seed; const rnd = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31 - 0.5
  const ax = pitchDeg * Math.PI / 180, ay = yawDeg * Math.PI / 180
  const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay)
  return tagModel(60).map(([x, y, z]) => {
    const y1 = y * cx - z * sx, z1 = y * sx + z * cx
    const x2 = x * cy + z1 * sy, z2 = -x * sy + z1 * cy
    const Z = 500 + z2
    return { x: 500 * x2 / Z + noisePx * rnd(), y: 500 * y1 / Z + noisePx * rnd() }
  })
}

test('refinement recovers a mixed 15°/15° tilt that POSIT turns into pure yaw, and tells the solutions apart', () => {
  const posit = new POS.Posit(60, 500)
  const corners = synth(15, 15, 0.6)
  const p = posit.pose(corners)
  const a = refinePose(p.bestRotation, p.bestTranslation, corners, 60, 500)
  const b = refinePose(p.alternativeRotation, p.alternativeTranslation, corners, 60, 500)
  const best = a.rms <= b.rms ? a : b
  const n = facingNormalCam(best.R)
  assert.ok(best.rms < 1.0, `rms ${best.rms}`)
  assert.ok(best.rms <= reprojectionRms(p.bestRotation, p.bestTranslation, corners, 60, 500) + 1e-9, 'refinement never worsens')
  // top tilted away → face looks up (n.y > 0); in synth() a positive yaw brings the RIGHT edge
  // nearer → the face turns left (n.x < 0); both about sin(15°) ≈ 0.26
  assert.ok(n.y > 0.12 && n.y < 0.4, `n.y ${n.y}`)
  assert.ok(n.x < -0.12 && n.x > -0.4, `n.x ${n.x}`)
  assert.ok(Math.abs(a.rms - b.rms) > 0.3, `the wrong solution is distinguishable: ${a.rms} vs ${b.rms}`)
})

test('refinement on an exact frontal tag stays put', () => {
  const posit = new POS.Posit(60, 500)
  const corners = synth(0, 0, 0)
  const p = posit.pose(corners)
  const r = refinePose(p.bestRotation, p.bestTranslation, corners, 60, 500)
  near(r.rms, 0, 1e-6)
  near(r.t[2], 500, 1e-3)
})


test('solvePlanarPose finds the low-error minimum on near-field tilts where plain refinement got stuck', () => {
  const f = 219, size = 38, z0 = 160
  let s = 11; const rnd = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31 - 0.5
  const rot = (ax, ay) => { const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay); return ([x, y, z]) => { const y1 = y * cx - z * sx, z1 = y * sx + z * cx; return [x * cy + z1 * sy, y1, -x * sy + z1 * cy] } }
  const posit = new POS.Posit(size, f)
  let bad = 0, total = 0, wrongTilt = 0
  for (const pitch of [-25, -15, 0, 15, 25]) for (const yaw of [-20, 0, 20]) for (let trial = 0; trial < 3; trial++) {
    const r = rot(pitch * Math.PI / 180, yaw * Math.PI / 180)
    const corners = tagModel(size).map(p => { const [x, y, z] = r(p); return { x: f * (x + 90) / (z0 + z) + 0.6 * rnd(), y: f * (y - 30) / (z0 + z) + 0.6 * rnd() } })
    const sol = solvePlanarPose(corners, size, f, posit)
    total++
    if (sol.rms > 1.0) bad++
    // true facing normal of the synthetic tag (model −z through the rotation, z flipped)
    const nTrue = (() => { const [x, y, z] = r([0, 0, -1]); return { x, y, z: -z } })()
    const n = facingNormalCam(sol.R)
    const dot = n.x * nTrue.x + n.y * nTrue.y + n.z * nTrue.z
    if (dot < 0.9 && sol.rmsAlt != null && Math.abs(sol.rmsAlt - sol.rms) > 0.3) wrongTilt++   // clearly separable, yet wrong
  }
  assert.equal(bad, 0, `${bad} of ${total} above 1 px`)
  assert.ok(wrongTilt <= 2, `${wrongTilt} clearly separable cases picked the wrong tilt`)
})
