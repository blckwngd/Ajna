import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PocketWatch, attackRangeOf, announceRangeM, SETTLE_MS, NEW_GAP_MS, DANGER_REPEAT_MS, FORGET_MS, STILL_MAX_M } from './pocketWatch.js'
import { PocketMode, announcementText, spokenDistance } from './PocketMode.js'

const T0 = Date.parse('2026-12-30T12:00:00Z')
const thing = (id, d, extra = {}) => ({ o: { id, type: 'chest', ...extra }, d })
const enemy = (id, d, state = {}) => thing(id, d, { type: 'enemy', actions: [{ key: 'attack', max_distance: 30 }], state })

/** A watch that has seen `entries` at T0 and is past the settling time. */
function settled(entries = [thing('bench', 50)], rangeM = 500) {
  const w = new PocketWatch()
  assert.deepEqual(w.update({ entries, rangeM, now: T0 }), [])
  return { w, at: T0 + SETTLE_MS + 1, step: (list, now) => w.update({ entries: list, rangeM, now }) }
}

test('what is there at the start is not news, also when it arrives late', () => {
  const { w, at } = settled()
  const late = [thing('bench', 50), thing('late', 40)]
  assert.deepEqual(w.update({ entries: late, rangeM: 500, now: T0 + 3000 }), [])
  assert.deepEqual(w.update({ entries: late, rangeM: 500, now: at }), [])
})

test('an empty world does not start the settling time', () => {
  const w = new PocketWatch()
  w.update({ entries: [], rangeM: 500, now: T0 })
  assert.deepEqual(w.update({ entries: [thing('a', 10)], rangeM: 500, now: T0 + 60_000 }), [])
})

test('something new nearby is told once', () => {
  const { step, at } = settled()
  const list = [thing('bench', 50), thing('new', 40)]
  assert.deepEqual(step(list, at).map(a => [a.kind, a.o.id]), [['new', 'new']])
  assert.deepEqual(step(list, at + NEW_GAP_MS + 1), [])
})

test('the range of the scanner bounds it, still things have to be near', () => {
  const { step, at } = settled([thing('bench', 5)], 50)
  assert.deepEqual(step([thing('bench', 5), thing('far', 60)], at), [])
  const plane = { id: 'p', type: 'aircraft', state: { adsb: { trk: 90, v: 200 } } }
  assert.equal(announceRangeM(plane, 10000), 10000)
  assert.equal(announceRangeM({ id: 'c', type: 'chest' }, 10000), STILL_MAX_M)
  assert.equal(announceRangeM({ id: 'c', type: 'chest' }, 100), 100)
})

test('news during the pause are told together, what left again is dropped', () => {
  const { step, at } = settled()
  const bench = thing('bench', 50)
  assert.equal(step([bench, thing('a', 40)], at).length, 1)
  assert.deepEqual(step([bench, thing('a', 40), thing('b', 40), thing('c', 40), thing('d', 40)], at + 5000), [])
  assert.deepEqual(step([bench, thing('a', 40), thing('b', 40), thing('c', 40)], at + 10_000), [])
  assert.deepEqual(step([bench, thing('b', 40), thing('c', 40)], at + NEW_GAP_MS), [{ kind: 'new', count: 2 }])
})

test('something wavering at the edge is not told again, after a long absence it is', () => {
  const { step, at } = settled()
  assert.equal(step([thing('a', 40)], at).length, 1)
  step([], at + 1000)
  assert.deepEqual(step([thing('a', 40)], at + 60_000), [])
  step([], at + 60_000 + FORGET_MS + 1)
  assert.equal(step([thing('a', 40)], at + 62_000 + FORGET_MS).length, 1)
})

test('an enemy in attack range comes first, at once and not every time', () => {
  const { step, at } = settled([enemy('e', 80)])
  assert.deepEqual(step([enemy('e', 31)], at), [])
  const now = [enemy('e', 29), thing('a', 40)]
  assert.deepEqual(step(now, at + 2000).map(a => [a.kind, a.o.id]), [['danger', 'e']])
  assert.deepEqual(step(now, at + 4000).map(a => [a.kind, a.o.id]), [['new', 'a']])
  assert.deepEqual(step(now, at + 60_000), [])
  assert.deepEqual(step(now, at + 2000 + DANGER_REPEAT_MS).map(a => a.kind), ['danger'])
})

test('an enemy is a danger from the first moment on, whatever the range', () => {
  const w = new PocketWatch()
  assert.deepEqual(w.update({ entries: [enemy('e', 20)], rangeM: 10, now: T0 }).map(a => a.kind), ['danger'])
})

test('dead enemies and peaceful figures are no danger', () => {
  assert.equal(attackRangeOf(enemy('e', 1).o), 30)
  assert.equal(attackRangeOf(enemy('e', 1, { hp: { current: 0, max: 50 } }).o), 0)
  assert.equal(attackRangeOf({ type: 'npc', actions: [{ key: 'attack', max_distance: 30 }] }), 0)
  assert.equal(attackRangeOf({ type: 'enemy', state: { actions: [{ key: 'attack', max_distance: 25 }] } }), 25)
  assert.equal(attackRangeOf({ type: 'enemy' }), 0)
})

test('sentences are short', () => {
  assert.equal(announcementText({ kind: 'danger', ...enemy('e', 5) }), 'Ein Gegner befindet sich in Angriffsreichweite.')
  assert.equal(announcementText({ kind: 'new', count: 3 }), '3 neue Objekte in der Nähe.')
  assert.equal(announcementText({ kind: 'new', ...thing('a', 43), fresh: true }), 'Eine Truhe ist aufgetaucht. 40 Meter.')
  assert.equal(announcementText({ kind: 'new', ...thing('a', 170, { type: 'nonsense' }) }), 'Ein neues Objekt in der Nähe. 150 Meter.')
  assert.equal(announcementText({ kind: 'new', ...thing('a', 4200, { type: 'aircraft' }) }), 'Ein Flugzeug in der Nähe. 4 Kilometer.')
  assert.equal(announcementText({ kind: 'new', ...thing('a', 3, { state: { label: 'Straßenbahn' } }) }), 'Straßenbahn in der Nähe. 10 Meter.')
  assert.equal(spokenDistance(97), '100 Meter')
})

test('the mode feeds the watch and resets on mode, range, jump and new servers', async () => {
  const HERE = { lat: 50.45, lon: 7.53 }, at = (m) => ({ lat: HERE.lat + m / 111320, lon: HERE.lon })
  let objects = [{ id: 'bench', type: 'poi', ...at(20) }], pos = { ...HERE, source: 'real', accuracy: 5 }
  let range = 100, mode = 'all', servers = [{ id: 's1', isConnected: true }]
  const cb = {}, buzz = [], said = []
  const p = new PocketMode({
    ajna: { getObjectList: () => objects, getServers: () => servers, onObjectsChanged: () => () => {}, onServersChanged: (f) => { cb.server = f; return () => {} } },
    positionSource: { getWorldPosition: () => pos, onPosition: () => () => { cb.left = true } },
    filters: { getMode: () => mode, onChange: (f) => { cb.filter = f; return () => {} } },
    getRangeM: () => range, vibrate: (e) => buzz.push(e), log: (s) => said.push(s),
  })
  p._say = async () => {}
  let now = T0
  const run = (ms = 2000) => { now += ms; p.check(now) }
  const add = (id, m) => { objects = [...objects, { id, type: 'chest', ...at(m) }] }
  p.check(now); assert.equal(buzz.length, 0)
  await p.setActive(true)
  run(); run(SETTLE_MS)
  add('a', 30); run()
  assert.deepEqual([buzz, said], [['nearby'], ['Eine Truhe in der Nähe. 30 Meter.']])

  const silent = (change, label) => { change(); add(label, 40); run(NEW_GAP_MS); run(SETTLE_MS); run(NEW_GAP_MS); assert.equal(buzz.length, 1, label) }
  silent(() => { range = 200 }, 'range')
  silent(() => { mode = 'game'; cb.filter() }, 'mode')
  silent(() => { servers = [...servers, { id: 's2', isConnected: true }]; cb.server() }, 'server')
  silent(() => { pos = { ...pos, lat: pos.lat + 0.01 }; objects = objects.map(o => ({ ...o, lat: o.lat + 0.01 })); HERE.lat += 0.01 }, 'jump')

  cb.filter()                                 // manifests were refreshed, nothing changed
  add('b', 50); run(NEW_GAP_MS); assert.equal(buzz.length, 2)
  pos = { ...pos, accuracy: 400 }; add('c', 60); run(NEW_GAP_MS); assert.equal(buzz.length, 2)
  await p.setActive(false); assert.ok(cb.left)
  pos = { ...pos, accuracy: 5 }; run(NEW_GAP_MS); assert.equal(buzz.length, 2)
})
