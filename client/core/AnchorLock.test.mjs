// Tests for client/core/AnchorLock.js — the transform chain from a POSIT pose
// to the object's world matrix, with Babylon's real matrices and the real POSIT.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as B from '@babylonjs/core/Maths/math.vector.js'
import { tagInCamera, tagInObject, objectWorldFromDetection, childWorldFromLocal, AnchorLock, anchorPlacementFromTagWorld, tagPoseInObject } from './AnchorLock.js'
import { facingNormalCam } from './ArucoPose.js'
import { POS } from './vendor/js-aruco2/index.js'

const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, msg || `${a} ≈ ${b}`)
const nearV = (v, [x, y, z], eps = 1e-6, msg) => { near(v.x, x, eps, msg); near(v.y, y, eps, msg); near(v.z, z, eps, msg) }
const posit = new POS.Posit(60, 700)
const frontal = posit.pose([{ x: -50, y: 50 }, { x: 50, y: 50 }, { x: 50, y: -50 }, { x: -50, y: -50 }])

test('a frontal tag 0.42 m ahead lands at −z in the camera frame, facing the camera', () => {
  const M = tagInCamera(B, frontal)
  nearV(M.getTranslation(), [0, 0, -0.42])
  const facing = B.Vector3.TransformNormal(new B.Vector3(0, 0, 1), M)
  nearV(facing, [0, 0, 1])   // tag +z (out of the face) points back at the camera
  const right = B.Vector3.TransformNormal(new B.Vector3(1, 0, 0), M)
  nearV(right, [1, 0, 0])
})

test('a tag right and above the centre keeps +x/+y', () => {
  const p = posit.pose([{ x: 150, y: 150 }, { x: 250, y: 150 }, { x: 250, y: 50 }, { x: 150, y: 50 }])
  const t = tagInCamera(B, p).getTranslation()
  assert.ok(t.x > 0.1 && t.y > 0.05 && t.z < -0.3, JSON.stringify(t))
})

test('the object facing from the matrix agrees with facingNormalCam for a yawed tag', () => {
  const yaw = Math.PI / 6, f = 700, s = 30
  const P = [[-s, s], [s, s], [s, -s], [-s, -s]].map(([x, y]) => { const X = x * Math.cos(yaw), Z = 700 + x * Math.sin(yaw); return { x: f * X / Z, y: f * y / Z } })
  const p = posit.pose(P)
  const n = facingNormalCam(p.bestRotation)
  const facing = B.Vector3.TransformNormal(new B.Vector3(0, 0, 1), tagInCamera(B, p))
  nearV(facing, [n.x, n.y, n.z], 1e-6)
  assert.ok(n.x > 0.4 && n.z > 0.8)
})

test('camera pose carries into the world: camera at (10, 1.7, 5) turned 90° left', () => {
  // camera looks along −z locally; yaw +90° about y turns −z into −x (west)
  const camWorld = B.Matrix.Compose(B.Vector3.One(), B.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0), new B.Vector3(10, 1.7, 5))
  const M = objectWorldFromDetection(B, camWorld, frontal, null)
  const t = M.getTranslation()
  nearV(t, [10 - 0.42, 1.7, 5], 1e-6)
  const facing = B.Vector3.TransformNormal(new B.Vector3(0, 0, 1), M)
  nearV(facing, [1, 0, 0], 1e-6)   // faces back east, toward the camera
})

test('a tag offset in the object frame shifts the object origin the other way', () => {
  const M = objectWorldFromDetection(B, B.Matrix.Identity(), frontal, { x: 0.5, y: 0, z: 0 })
  nearV(M.getTranslation(), [-0.5, 0, -0.42], 1e-6)   // tag is 0.5 m right of the origin → origin 0.5 m left of the tag
  const M2 = objectWorldFromDetection(B, B.Matrix.Identity(), frontal, { x: 0, y: -1, z: 0 })
  nearV(M2.getTranslation(), [0, 1, -0.42], 1e-6)
  near(tagInObject(B, null).getTranslation().x, 0)
})

test('children follow the parent frame: east is +x, north is +z, heading turns about y', () => {
  const parent = B.Matrix.Translation(3, 0, 7)
  const c = childWorldFromLocal(B, parent, { east: 1, north: 2, up: 0.5, heading: 0 })
  nearV(c.getTranslation(), [4, 0.5, 9])
  const parentTurned = B.Matrix.Compose(B.Vector3.One(), B.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0), new B.Vector3(0, 0, 0))
  const c2 = childWorldFromLocal(B, parentTurned, { east: 0, north: 1, up: 0 })
  const t2 = c2.getTranslation()
  near(Math.abs(t2.x), 1, 1e-6); near(t2.z, 0, 1e-6)   // "north" of a parent turned 90° lies along x
})

test('AnchorLock pauses the object while seen, places children, releases after the hold', () => {
  // getWorldMatrix() behaves like Babylon's cache: it returns the matrix from BEFORE
  // the lock (stale) — children must not be placed from it.
  const mkRoot = () => ({ position: new B.Vector3(99, 99, 99), rotation: new B.Vector3(0, 0, 0), rotationQuaternion: null, parent: null,
    getWorldMatrix() { return B.Matrix.Translation(99, 99, 99) } })
  const objs = { rack: { root: mkRoot(), transformPaused: false }, srv: { root: mkRoot(), transformPaused: false }, far: { root: mkRoot(), transformPaused: false } }
  const kids = { rack: [{ id: 'srv', local: { east: 0, north: 0, up: -1, heading: 0 } }, { id: 'far', local: null }] }
  const lock = new AnchorLock({ B, getCameraWorld: () => B.Matrix.Identity(), getObject: id => objs[id], childrenOf: id => kids[id] || [], holdMs: 400 })
  const det = { objId: 'rack', side: 50, pose: frontal, cand: { tag: { pose: { x: 0, y: 0, z: 0 } } } }
  lock.update([det], 1000)
  assert.ok(lock.isLocked('rack'))
  assert.equal(objs.rack.transformPaused, true)
  nearV(objs.rack.root.position, [0, 0, -0.42])
  assert.equal(objs.srv.transformPaused, true)
  nearV(objs.srv.root.position, [0, -1, -0.42])          // one metre below the rack origin
  assert.equal(objs.far.transformPaused, false)          // child without local keeps its own coordinates
  lock.update([], 1200)                                   // gone for 200 ms: still held
  assert.ok(lock.isLocked('rack'))
  lock.update([], 1500)                                   // 500 ms: released, back to Euler
  assert.ok(!lock.isLocked('rack'))
  assert.equal(objs.rack.transformPaused, false)
  assert.equal(objs.rack.root.rotationQuaternion, null)
  assert.equal(objs.srv.transformPaused, false)
})

test('after the hold the object glides back to its geo pose instead of jumping', () => {
  const mkRoot = () => ({ position: new B.Vector3(0, 0, 0), rotation: new B.Vector3(0, 0, 0), rotationQuaternion: null, parent: null,
    getWorldMatrix() { return B.Matrix.Identity() } })
  const objs = { rack: { root: mkRoot(), transformPaused: false } }
  const lock = new AnchorLock({ B, getCameraWorld: () => B.Matrix.Identity(), getObject: id => objs[id], childrenOf: () => [], holdMs: 1500, fadeMs: 800 })
  const det = { objId: 'rack', side: 50, pose: frontal, cand: { tag: { pose: { x: 0, y: 0, z: 0 } } } }
  lock.update([det], 1000)
  nearV(objs.rack.root.position, [0, 0, -0.42])            // locked at the detected pose
  lock.update([], 2000)                                     // gone for 1 s: still held
  assert.ok(lock.isLocked('rack'))
  lock.update([], 2600)                                     // 1.6 s: released, glide starts
  assert.ok(!lock.isLocked('rack') && lock.isFading('rack'))
  assert.equal(objs.rack.transformPaused, false)
  // The engine now writes the geo pose each frame (10 m east); the lock blends.
  objs.rack.root.position.set(10, 0, 0)
  lock.update([], 3000)                                     // 400 ms of 800: halfway
  const p = objs.rack.root.position
  assert.ok(p.x > 4 && p.x < 6, `x ${p.x}`); assert.ok(p.z < 0 && p.z > -0.42, `z ${p.z}`)
  objs.rack.root.position.set(10, 0, 0)
  lock.update([], 3500)                                     // 900 ms: done, the engine's pose stands
  assert.ok(!lock.isFading('rack'))
  nearV(objs.rack.root.position, [10, 0, 0])
  // Seen again while gliding: the lock takes over at once, no glide left.
  lock.update([det], 3600); lock.update([], 3700)
  objs.rack.root.position.set(10, 0, 0)
  lock.update([det], 3800)
  assert.ok(lock.isLocked('rack') && !lock.isFading('rack'))
  nearV(objs.rack.root.position, [0, 0, -0.42])
  // releaseAll lets go at once (tracking switched off): no glide.
  lock.releaseAll()
  assert.ok(!lock.isLocked('rack') && !lock.isFading('rack'))
})

test('a tag world matrix becomes record fields: position, altitude above ground, heading from the facing', () => {
  const geo = { toWorld: (x, y, z) => ({ lat: 50 + z / 111320, lon: 7 + x / 71000 }), terrainHeightAt: () => 0.5 }
  // tag at (10, 1.7, 5) facing +x (east)
  const M = B.Matrix.Compose(B.Vector3.One(), B.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0), new B.Vector3(10, 1.7, 5))
  const r = anchorPlacementFromTagWorld(B, M, geo)
  near(r.altitude, 1.2)
  near(r.lon, 7 + 10 / 71000, 1e-9); near(r.lat, 50 + 5 / 111320, 1e-9)
  // facing yaw +90° → rotation.y = −heading convention → heading 270
  near(r.heading, 270, 1e-6)
})

test('the pose of a second tag relative to the object round-trips through tagInObject', () => {
  const objectWorld = B.Matrix.Compose(B.Vector3.One(), B.Quaternion.RotationYawPitchRoll(0.4, 0, 0), new B.Vector3(3, 1, -2))
  const pose = { x: 0.5, y: -1, z: 0.1, rx: 0, ry: 30, rz: 0 }
  const tagWorld = tagInObject(B, pose).multiply(objectWorld)
  const back = tagPoseInObject(B, tagWorld, objectWorld)
  near(back.x, 0.5, 1e-3); near(back.y, -1, 1e-3); near(back.z, 0.1, 1e-3); near(back.ry, 30, 1e-2); near(back.rx, 0, 1e-2)
})
