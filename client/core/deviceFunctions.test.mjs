// node --test client/core/deviceFunctions.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { devicesEnabled, setDevicesEnabled, DEVICES_KEY, DEVICES_EVENT } from './deviceFunctions.js'

const mkStorage = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k), map: m }
}

test('default: off for a player without devices, on when a device was remembered before the switch existed', () => {
  assert.equal(devicesEnabled(mkStorage()), false)
  assert.equal(devicesEnabled(mkStorage({ 'ajna.uwb.devices': '{"viewer":{"address":"D4:0A:93:96:0B:51","name":"DW4425"}}' })), true)
  assert.equal(devicesEnabled(mkStorage({ 'ajna.aim.watches': '["Bangle"]' })), true)
  assert.equal(devicesEnabled(mkStorage({ 'ajna.uwb.devices': '{}', 'ajna.aim.watches': '[]' })), false, 'empty stores are no devices')
  assert.equal(devicesEnabled(mkStorage({ 'ajna.uwb.devices': 'kaputt' })), false)
  assert.equal(devicesEnabled(null), false)
})

test('an explicit decision wins over the remembered devices, and is announced', () => {
  const st = mkStorage({ 'ajna.uwb.devices': '{"viewer":{"address":"D4:0A:93:96:0B:51"}}' })
  const seen = []
  const win = { dispatchEvent: ev => seen.push(ev.type + ':' + ev.detail) }
  setDevicesEnabled(false, st, win)
  assert.equal(st.map.get(DEVICES_KEY), '0')
  assert.equal(devicesEnabled(st), false, 'off although a tag is remembered')
  setDevicesEnabled(true, st, win)
  assert.equal(devicesEnabled(st), true)
  assert.deepEqual(seen, [DEVICES_EVENT + ':false', DEVICES_EVENT + ':true'])
  setDevicesEnabled(true, st, null)   // no window (tests, worker): still persists
  assert.equal(st.map.get(DEVICES_KEY), '1')
})
