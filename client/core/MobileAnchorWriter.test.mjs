// Tests for client/core/MobileAnchorWriter.js — who writes a mobile object's pose.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MobileAnchorWriter } from './MobileAnchorWriter.js'

function setup({ mode = 'mobile', updated = 'u1' } = {}) {
  const rec = { id: 'a', updated, state: { anchor: { mode, tags: [{ kind: 'aruco', dict: 'd', id: 1, sizeM: 0.06 }] } } }
  const root = { position: { x: 1, y: 1.2, z: 2 }, rotation: { y: 0.3 }, rotationQuaternion: null }
  const writes = []
  let fail = false
  const manager = { updateObject: async (id, data) => { if (fail) { const e = new Error('403'); e.status = 403; throw e } writes.push({ id, ...data }); return { ...rec, updated: 'own-' + writes.length } } }
  const w = new MobileAnchorWriter({
    geo: { origin: { lat: 50, lon: 7 }, toWorld: (x, y, z) => ({ lat: 50 + z / 111320, lon: 7 + x / 71000 }), terrainHeightAt: () => 0.2 },
    manager, lock: { lockedIds: () => ['a'] },
    getObject: () => ({ root }), getRecord: () => rec, anchorOf: (r) => r.state.anchor,
  })
  let t = 1000; w.now = () => t
  const tick = async (dt = 0) => { t += dt; w.update(t); await new Promise(r => setTimeout(r, 0)) }
  return { w, rec, root, writes, tick, setFail: (v) => { fail = v } }
}

test('writes lat/lon/altitude/heading once per second, only on change', async () => {
  const { w, root, writes, tick } = setup()
  await tick()
  assert.equal(writes.length, 1)
  assert.ok(Math.abs(writes[0].altitude - 1.0) < 1e-9)
  assert.ok(Math.abs(writes[0].heading - (((-0.3 * 180 / Math.PI) % 360 + 360) % 360)) < 1e-9)
  await tick(500); assert.equal(writes.length, 1, 'throttled')
  await tick(600); assert.equal(writes.length, 1, 'unchanged pose → no write')
  root.position.x += 0.2
  await tick(1100); assert.equal(writes.length, 2, 'moved 20 cm → write')
  assert.equal(w.writes, 2)
})

test('a foreign change of the record suspends the observer and marks telemetry fresh', async () => {
  const { w, rec, root, writes, tick } = setup()
  await tick(); assert.equal(writes.length, 1)
  assert.equal(w.telemetryFresh('a'), false, 'our own write is not telemetry')
  rec.updated = 'agent-1'               // someone else wrote the record
  root.position.x += 1
  await tick(5000)
  assert.equal(writes.length, 1, 'observer stays quiet')
  assert.equal(w.telemetryFresh('a'), true)
  assert.ok(w.deferred >= 1)
  await tick(10500)                     // freshness window over
  assert.equal(w.telemetryFresh('a'), false)
  assert.equal(writes.length, 2, 'observer writes again')
})

test('no writes for fixed anchors; a refusal backs off for a minute', async () => {
  const fixed = setup({ mode: 'fixed' })
  await fixed.tick(); assert.equal(fixed.writes.length, 0)
  const { w, root, writes, tick, setFail } = setup()
  setFail(true)
  await tick(); assert.equal(writes.length, 0)
  setFail(false); root.position.x += 1
  await tick(30000); assert.equal(writes.length, 0, 'still backing off')
  await tick(31000); assert.equal(writes.length, 1, 'backoff over')
  assert.equal(w.writes, 1)
})
