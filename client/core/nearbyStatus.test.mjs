// Tests für nearbyStatus.js — die Zeile der dauerhaften Benachrichtigung:
// nächstes Objekt und Anzahl im Umkreis von 50 m, Inhaltsfilter beachtet.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nearbyObjects, nearbyStatusText, serversText, distM, NEARBY_RADIUS_M } from './nearbyStatus.js'

// Koblenz, Deutsches Eck — 1 m ≈ 0,000009° Breite, ≈ 0,000013° Länge.
const HERE = { lat: 50.3644, lon: 7.6056, source: 'real' }
const obj = (id, dNorthM, dEastM, extra = {}) => ({
  id, name: id, type: 'default',
  lat: HERE.lat + dNorthM / 111320,
  lon: HERE.lon + dEastM / (111320 * Math.cos(HERE.lat * Math.PI / 180)),
  ...extra,
})

test('die Entfernung stimmt auf den Meter', () => {
  const o = obj('a', 30, 40)
  assert.ok(Math.abs(distM(HERE.lat, HERE.lon, o.lat, o.lon) - 50) < 0.2)
})

test('nur Objekte im Umkreis, nächstes zuerst', () => {
  const list = nearbyObjects({ objects: [obj('weit', 80, 0), obj('nah', 5, 0), obj('mittel', 30, 0)], pos: HERE })
  assert.deepEqual(list.map(e => e.o.id), ['nah', 'mittel'])
  assert.equal(NEARBY_RADIUS_M, 50)
})

test('Inhaltsfilter, Inventar und eigene Anwesenheit bleiben draußen', () => {
  const filters = { matches: (o) => o.state?.source !== 'blocked' }
  const objects = [
    obj('ok', 10, 0),
    obj('gefiltert', 5, 0, { state: { source: 'blocked' } }),
    obj('getragen', 5, 0, { carried_by: 'jemand' }),
    obj('ich', 1, 0, { type: 'player', owner: 'me', state: { seenAt: new Date().toISOString() } }),
    obj('du', 2, 0, { type: 'player', owner: 'other', state: { seenAt: new Date().toISOString() } }),
    obj('gespenst', 2, 0, { type: 'player', owner: 'ghost', state: { seenAt: new Date(Date.now() - 36e5).toISOString() } }),
  ]
  const list = nearbyObjects({ objects, pos: HERE, filters, selfId: 'me' })
  assert.deepEqual(list.map(e => e.o.id), ['du', 'ok'])
})

test('die Zeile: nächstes Objekt mit Entfernung und die Anzahl', () => {
  assert.equal(nearbyStatusText({ objects: [obj('Laterne', 12, 0), obj('Bank', 30, 0)], pos: HERE }),
    'Nächstes: Laterne (12 m) · 2 Objekte im Umkreis')
  assert.equal(nearbyStatusText({ objects: [obj('Laterne', 12, 0)], pos: HERE }),
    'Nächstes: Laterne (12 m) · 1 Objekt im Umkreis')
  assert.equal(nearbyStatusText({ objects: [obj('weit', 200, 0)], pos: HERE }), 'Kein Objekt im Umkreis von 50 m')
})

test('vor dem ersten echten Fix wird der Standort gesucht', () => {
  assert.equal(nearbyStatusText({ objects: [obj('x', 1, 0)], pos: null }), 'Standort wird gesucht …')
  assert.equal(nearbyStatusText({ objects: [obj('x', 1, 0)], pos: { ...HERE, source: 'last' } }), 'Standort wird gesucht …')
  assert.equal(nearbyStatusText({ objects: [obj('x', 1, 0)], pos: { ...HERE, source: 'dummy' } }), 'Standort wird gesucht …')
})

test('die Zahl der verbundenen Server steht hinten dran — in jeder der drei Zeilen', () => {
  assert.equal(nearbyStatusText({ objects: [obj('Laterne', 12, 0)], pos: HERE, connectedServers: 2 }),
    'Nächstes: Laterne (12 m) · 1 Objekt im Umkreis · 2 Server verbunden')
  assert.equal(nearbyStatusText({ objects: [], pos: HERE, connectedServers: 1 }),
    'Kein Objekt im Umkreis von 50 m · 1 Server verbunden')
  assert.equal(nearbyStatusText({ objects: [], pos: null, connectedServers: 0 }),
    'Standort wird gesucht … · kein Server verbunden')
  // Ohne Angabe bleibt die Zeile wie bisher.
  assert.equal(nearbyStatusText({ objects: [], pos: HERE }), 'Kein Objekt im Umkreis von 50 m')
  assert.equal(serversText(null), '')
  assert.equal(serversText(undefined), '')
})
