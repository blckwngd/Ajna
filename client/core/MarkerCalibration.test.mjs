// Tests for client/core/MarkerCalibration.js — focal length from the tag sheet,
// against a synthetic camera (the same check that ran for the spike).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homography, rmsError, Estimator, calibrateFrame, focalNorm, saveFocalNorm, clearFocalNorm, cameraKeyOf, DEFAULT_FN } from './MarkerCalibration.js'
import { sheetLayout, parseIds } from './MarkerSheet.js'

const sheet = sheetLayout({ ids: parseIds('0-11', 250), mm: 30 })
const F = 812, W = 640, H = 480

let seed = 7
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
const gauss = () => { const u = rnd() || 1e-9, v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }
function rot(ax, ay, az) {
  const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), cz = Math.cos(az), sz = Math.sin(az)
  const Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]], Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]
  const m = (A, B) => A.map((r, i) => B[0].map((_, j) => r.reduce((s, _, k) => s + A[i][k] * B[k][j], 0)))
  return m(m(Rz, Ry), Rx)
}
// Project the sheet (centred) with pose R,t; returns detector-style markers (px, y down, origin top-left)
function view(tiltX, tiltY, dist, noise, shift = 0) {
  const R = rot(tiltX, tiltY, rnd() * 6.28), t = [(rnd() - 0.5) * 100, (rnd() - 0.5) * 100, dist]
  const markers = []
  for (const tag of sheet.tags) {
    const corners = tag.corners.map(p => {
      const X = p.x - sheet.widthMm / 2, Y = p.y - sheet.heightMm / 2
      const c = [R[0][0] * X + R[0][1] * Y + t[0], R[1][0] * X + R[1][1] * Y + t[1], R[2][0] * X + R[2][1] * Y + t[2]]
      return { x: F * c[0] / c[2] + W / 2 + noise * gauss(), y: F * c[1] / c[2] + H / 2 + noise * gauss() }
    })
    if (corners.some(p => p.x < 0 || p.x > W || p.y < 0 || p.y > H)) continue
    markers.push({ id: tag.id, corners: corners.map((_, i) => corners[(i + shift) % 4]) })
  }
  return markers
}

test('the sheet layout is a fixed grid with known corners', () => {
  assert.equal(sheet.tags.length, 12)
  assert.equal(sheet.cols, 3)
  assert.equal(sheet.rows, 4)
  assert.deepEqual(sheet.tags[0].corners[0], { x: 3.75, y: 3.75 })       // quiet zone = 30/8
  assert.equal(sheet.tags[1].corners[0].x - sheet.tags[0].corners[0].x, sheet.colPitch)
  assert.equal(sheet.byId.get(11).row, 3)
})

test('an exact view reproduces the homography and the focal length', () => {
  const est = new Estimator({ provisionalF: W })
  const { report, shift } = calibrateFrame(est, sheet, view(0.6, 0.2, 500, 0), W, H)
  assert.ok(report.ok, JSON.stringify(report))
  assert.ok(report.rms < 1e-6)
  assert.equal(shift, 0)
  assert.ok(Math.abs(report.fFrame - F) < 0.5, `f ${report.fFrame}`)
})

test('a fronto-parallel view carries no information and is rejected as too flat', () => {
  const est = new Estimator({ provisionalF: W })
  const { report } = calibrateFrame(est, sheet, view(0, 0, 500, 0.3), W, H)
  assert.equal(report.ok, false)
  assert.equal(report.why, 'tilt')
  assert.equal(est.f(), null)
})

test('a rotated corner order is recognised and undone', () => {
  const est = new Estimator({ provisionalF: W })
  const { report, shift } = calibrateFrame(est, sheet, view(0.6, 0.2, 500, 0), W, H)
  assert.ok(report.ok)
  const r2 = calibrateFrame(new Estimator({ provisionalF: W }), sheet, view(0.6, 0.2, 500, 0, 1), W, H)
  assert.equal(r2.shift, 3, 'shift by one is undone by shifting three')
  assert.ok(r2.report.ok)
  assert.equal(shift, 0)
})

test('fewer than two sheet tags give no frame', () => {
  const est = new Estimator({ provisionalF: W })
  const { report } = calibrateFrame(est, sheet, [{ id: 3, corners: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 2 }] }, { id: 99, corners: [] }], W, H)
  assert.equal(report.why, 'points')
})

test('150 noisy views recover f within a few percent and reject the flat ones', () => {
  for (const [noise, tol] of [[0.3, 0.01], [1.0, 0.03]]) {
    const est = new Estimator({ provisionalF: W })
    for (let i = 0; i < 150; i++) calibrateFrame(est, sheet, view((rnd() - 0.5) * 2.1, (rnd() - 0.5) * 2.1, 400 + rnd() * 500, noise), W, H)
    assert.ok(Math.abs(est.f() - F) / F < tol, `noise ${noise}: f ${est.f()}`)
    assert.ok(est.accepted() > 100)
    assert.ok(est.rejected.tilt > 0)
    assert.ok(est.median() > 0 && est.spread() >= 0)
  }
})

test('homography needs four points and maps them back within noise', () => {
  assert.equal(homography([{ x: 0, y: 0 }], [{ x: 0, y: 0 }]), null)
  const src = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
  const dst = [{ x: 100, y: 100 }, { x: 200, y: 110 }, { x: 190, y: 220 }, { x: 90, y: 200 }]
  const Hm = homography(src, dst)
  assert.ok(rmsError(Hm, src, dst) < 1e-6)
})

test('stored focal length: fallback, save, range check', () => {
  const store = new Map()
  const storage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }
  assert.deepEqual(focalNorm(storage), { fn: DEFAULT_FN, calibrated: false, camera: null })
  assert.ok(saveFocalNorm(0.7741, storage))
  assert.deepEqual(focalNorm(storage), { fn: 0.7741, calibrated: true, camera: null })
  storage.setItem('ajna.aruco.fn', '42')   // nonsense survives a reload as "not calibrated"
  assert.equal(focalNorm(storage).calibrated, false)
  clearFocalNorm(storage)
  assert.equal(store.size, 0)
})

test("the focal length is kept per camera: the ultra-wide's value never serves the main camera", () => {
  const store = new Map()
  const storage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }
  const MAIN = 'camera 0, facing back', WIDE = 'camera 2, facing back'
  saveFocalNorm(0.3427, storage, WIDE)
  assert.deepEqual(focalNorm(storage, WIDE), { fn: 0.3427, calibrated: true, camera: WIDE })
  assert.deepEqual(focalNorm(storage, MAIN), { fn: DEFAULT_FN, calibrated: false, camera: MAIN }, 'another lens: not calibrated')
  assert.deepEqual(focalNorm(storage), { fn: 0.3427, calibrated: true, camera: null }, 'camera unknown: the last result')
  saveFocalNorm(0.68, storage, MAIN)
  assert.equal(focalNorm(storage, WIDE).fn, 0.3427, 'the other camera keeps its own')
  assert.equal(focalNorm(storage, MAIN).fn, 0.68)
  assert.equal(focalNorm(storage).fn, 0.68)
  clearFocalNorm(storage, MAIN)
  assert.equal(focalNorm(storage, MAIN).calibrated, false)
  assert.equal(focalNorm(storage, WIDE).fn, 0.3427)
  clearFocalNorm(storage)
  assert.equal(store.size, 0)
  // the key is the track label
  assert.equal(cameraKeyOf({ srcObject: { getVideoTracks: () => [{ label: MAIN }] } }), MAIN)
  assert.equal(cameraKeyOf({ srcObject: null }), null)
  assert.equal(cameraKeyOf(null), null)
})
