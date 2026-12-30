// Scanner: modes, readings and map rules (scanModes, scanReadings, scanMap, AgentFilters).
import assert from 'node:assert/strict'
import { test } from 'node:test'

const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) }

const { modeOf, SCAN_MODES } = await import('./scanModes.js')
const { readingsFor, bearingDeg, ageText, courseOf, distanceText, windName } = await import('./scanReadings.js')
const { nextRange, zoomFor, roadStyle, RANGES_M, DEFAULT_RANGE_M } = await import('./scanMap.js')
const { modelPictureOf } = await import('./Appearance.js')
const { AgentFilters } = await import('./AgentFilters.js')
const { nextSelection } = await import('./FilterDialog.js')
const { factsOf, imageOf, lifeOf, photoCreditOf, storyOf } = await import('./objectFacts.js')

const HERE = { lat: 50.36, lon: 7.6 }

test('the agent decides, a specific layer before the general one', () => {
  const layers = [
    { key: 'all', mode: 'live', predicate: null },
    { key: 'infra', mode: 'tech', predicate: { field: 'state.moving', equals: false } },
  ]
  const matches = (r, p) => r.state.moving === p.equals
  assert.equal(modeOf({ type: 'x', state: { moving: false } }, layers, matches), 'tech')
  assert.equal(modeOf({ type: 'x', state: { moving: true } }, layers, matches), 'live')
})

test('agents without the field still land in the right place', () => {
  assert.equal(modeOf({ type: 'aircraft', state: { source: 'opensky' } }), 'live')
  assert.equal(modeOf({ type: 'poi', state: { source: 'wikipedia' } }), 'info')
  assert.equal(modeOf({ type: 'animal', state: { source: 'movebank' } }), 'live', 'a tracked stork is not game content')
  assert.equal(modeOf({ type: 'animal', state: { source: 'world-director' } }), 'game')
  assert.equal(modeOf({ type: 'item', state: { ha_bridge: true } }), 'tech')
  assert.equal(modeOf({ type: 'player', state: {} }), 'people')
  assert.equal(modeOf({ type: 'whatever', state: {} }), null)
})

test('a manifest cannot invent a mode', () => {
  assert.equal(modeOf({ type: 'poi', state: {} }, [{ key: 'all', mode: 'evil', predicate: null }]), 'info')
})

test('a mode shows its whole theme, the own selection rules again without it', () => {
  store.clear()
  const f = new AgentFilters({})
  const plane = { type: 'aircraft', state: { source: 'opensky' } }
  const cafe = { type: 'poi', state: { source: 'overpass' } }
  let calls = 0
  f.onChange(() => calls++)
  f.setMode('live')
  assert.deepEqual([f.matches(plane), f.matches(cafe)], [true, false])
  f.setMode('live')
  assert.equal(calls, 1, 'the same mode again is no change')
  f.setSelection('opensky', [])
  assert.equal(f.matches(plane), true, 'the preset shows it although the own selection has it off')
  f.setMode('all')
  assert.deepEqual([f.matches(plane), f.matches(cafe)], [false, true], 'the own selection is back')
  assert.equal(new AgentFilters({}).getMode(), 'all', 'a restart starts without a mode')
  f.setMode('nonsense')
  assert.equal(f.getMode(), 'all')
})

test('the switches show what the preset leaves on screen, and a tap always has an effect', () => {
  store.clear()
  const f = new AgentFilters({})
  const type = (key, equals, mode) => ({ key, mode, predicate: { field: 'type', equals } })
  f._layersBySource = {
    aisstream: { layers: [{ key: 'all', predicate: null }, type('cargo', 'ship')] },
    'world-director': { layers: [{ key: 'all', predicate: null }, type('npc', 'npc'), type('item', 'item')] },
    mixed: { layers: [{ key: 'all', mode: 'info', predicate: null }, type('bus', 'bus', 'live'), type('tram', 'tram', 'live')] },
  }
  const tap = (s, k) => f.setShownLayers(s, nextSelection(f._layers(s), f.shownLayers(s), k))
  const ship = { type: 'ship', state: { source: 'aisstream' } }, npc = { type: 'npc', state: { source: 'world-director' } }
  const tram = { type: 'tram', state: { source: 'mixed' } }
  assert.deepEqual(f.shownLayers('world-director'), ['all', 'npc', 'item'], 'no preset: everything on')
  f.setMode('live')
  assert.deepEqual(f.shownLayers('aisstream'), ['all', 'cargo'])
  assert.deepEqual(f.shownLayers('world-director'), [])
  assert.deepEqual(f.shownLayers('mixed'), ['bus', 'tram'])
  tap('world-director', 'npc')
  assert.deepEqual(f.shownLayers('world-director'), ['npc'])
  assert.deepEqual([f.matches(ship), f.matches(npc)], [true, true], 'added beside the preset')
  assert.equal(f.getSelection('world-director'), undefined, 'the stored selection is untouched')
  tap('world-director', 'npc')
  assert.equal(f.matches(npc), false)
  tap('mixed', 'tram')
  assert.deepEqual([f.shownLayers('mixed'), f.matches(tram)], [['bus'], false], 'off is off, also where the everything layer is outside the preset')
  assert.equal(f.getSelection('mixed'), undefined, 'also what is switched off within a preset is not stored')
  f.setMode('live')
  assert.deepEqual(f.shownLayers('mixed'), ['bus', 'tram'], 'the same preset again puts its switches back')
  f.setSelection('aisstream', [])
  assert.deepEqual(f.shownSources(), ['aisstream', 'mixed'], 'agents are asked for what the preset shows')
  tap('world-director', 'npc')
  f.setMode('info')
  assert.deepEqual(f.shownLayers('world-director'), [], 'the next preset starts clean')
  f.setMode('all')
  assert.deepEqual(f.shownLayers('world-director'), ['all', 'npc', 'item'])
})

test('the object card prints only facts the record carries', () => {
  const labels = (o, rel) => factsOf(o, rel).map(x => x.label)
  assert.deepEqual(factsOf({ type: 'item', state: {} }), [])
  const enemy = { type: 'enemy', name: 'Nebelbeißer', state: { hp: { current: 25, max: 20 } } }
  assert.deepEqual(lifeOf(enemy), { current: 20, max: 20 })
  assert.equal(lifeOf({ state: { hp: { current: 3, max: 0 } } }), null)
  assert.ok(!labels(enemy).includes('Leben'), 'life has its own bar')
  assert.deepEqual(labels({ type: 'poi', state: { osm_tags: { opening_hours: 'Mo-Fr 8-18', 'addr:street': 'Kai', cuisine: { evil: 1 } } } }), ['Geöffnet', 'Adresse'])
  assert.ok(factsOf({ type: 'poi', state: { destination: 'x'.repeat(500) } })[0].value.length <= 70)
  const quest = { type: 'call', state: { call: { task: 'Garn holen', status: 'claimed', rewardItems: ['a', 'b'] } } }
  assert.equal(storyOf(quest), 'Garn holen')
  assert.equal(storyOf(enemy, true), '', 'no filler beside values')
  assert.match(storyOf(enemy), /Nebelbeißer/)
  assert.equal(storyOf({ name: 'Fell', description: 'Dicht.' }, true), 'Dicht.')
  assert.deepEqual(factsOf(quest).filter(x => x.label === 'Status'), [{ label: 'Status', value: 'angenommen' }])
  assert.equal(imageOf({ state: { image: 'https://upload.wikimedia.org/a.jpg' } }), 'https://upload.wikimedia.org/a.jpg')
  for (const image of ['http://x/a.jpg', 'javascript:alert(1)', 'https://x/a"onload=1', 7]) assert.equal(imageOf({ state: { image } }), null)
})

test('a photo names its photographer', () => {
  const state = { photo: 'https://airport-data.com/a.jpg', photo_by: 'Jo', photo_link: 'https://airport-data.com/p/1' }
  assert.deepEqual(photoCreditOf({ state }), { by: 'Jo', link: state.photo_link })
  assert.equal(photoCreditOf({ state: { ...state, photo_link: 'javascript:alert(1)' } }), null)
})

test('a model of the client has a picture, any other has none', () => {
  const pic = (gltf, color) => modelPictureOf({ appearance: { gltf, color } })
  assert.deepEqual(pic('/models/Fox.glb', '#ff0000'), { src: '/models/thumbs/Fox.webp', tint: null }, 'textured models keep their colours')
  assert.equal(pic('/models/Slime.glb', '#00ff00').tint, '#00ff00')
  assert.equal(modelPictureOf({ _serverUrl: 'https://a.example', appearance: { gltf: '/models/quaternius_men/Punk.gltf' } }).src, '/models/thumbs/quaternius_men/Punk.webp')
  for (const url of ['https://x.example/house.glb', '/models/../secret.glb', '/models/a"b.glb', '']) assert.equal(pic(url), null)
})

test('bearing and wind names', () => {
  assert.equal(Math.round(bearingDeg(HERE, { lat: 50.37, lon: 7.6 })), 0)
  assert.equal(Math.round(bearingDeg(HERE, { lat: 50.36, lon: 7.61 })), 90)
  assert.equal(Math.round(bearingDeg(HERE, { lat: 50.36, lon: 7.59 })), 270)
  assert.equal(windName(359), 'N')
  assert.equal(windName(-90), 'W')
})

test('readings carry units and skip what was not measured', () => {
  const plane = { type: 'aircraft', altitude: 9750, state: { adsb: { v: 230, trk: 271 } } }
  const r = readingsFor(plane, { distanceM: 1330, bearing: 51 })
  assert.deepEqual(r.map(x => x.label), ['Entfernung', 'Peilung', 'Höhe', 'Tempo'])
  assert.equal(r[0].value + r[0].unit, '1,33km')
  assert.equal(r[3].value, '828')
  const ship = { type: 'ship', state: { course: 205, speed_mps: null } }
  assert.deepEqual(readingsFor(ship, { distanceM: 80, bearing: 1 }).map(x => x.label), ['Entfernung', 'Peilung', 'Kurs'],
    'an unknown speed is left out, not shown as 0')
  assert.equal(readingsFor({ type: 'poi' }, { distanceM: 5, bearing: 1 }).length, 2)
})

test('standing things have no course', () => {
  assert.equal(courseOf({ state: { moving: false, course_deg: 90 } }), null)
  assert.equal(courseOf({ state: { on_ground: true, adsb: { trk: 9 } } }), null)
  assert.equal(courseOf({ state: { course: 0 } }), 0, 'due north is a course')
})

test('distance and age', () => {
  assert.equal(distanceText(999.4), '999 m')
  assert.equal(distanceText(30000), '30,0 km')
  assert.equal(ageText('2026-12-29 12:00:00.000Z', Date.parse('2026-12-29T12:00:06Z')), 'vor 6 s')
  assert.equal(ageText(''), '')
})

test('range steps stop at both ends', () => {
  assert.equal(nextRange(RANGES_M[0], -1), RANGES_M[0])
  assert.equal(nextRange(RANGES_M.at(-1), 1), RANGES_M.at(-1))
  assert.equal(nextRange(500, 1), 1000)
  assert.ok(RANGES_M.includes(DEFAULT_RANGE_M))
  // pinched values in between
  assert.equal(nextRange(620, 1), 1000)
  assert.equal(nextRange(620, -1), 500)
  assert.equal(nextRange(620, 0), 1000)
  assert.equal(nextRange(500.0001, 1), 1000)
  assert.equal(nextRange(500.0001, 0), 500)
})

test('map zoom and scanner range describe the same scale', async () => {
  const { metresFor, zoomForMetres } = await import('./viewScale.js')
  assert.ok(Math.abs(metresFor(zoomForMetres(500, 50, 170), 50, 170) - 500) < 1e-6)
  assert.ok(Math.abs(metresFor(0, 0, 256) - 40075016.686) < 1)
})

test('the map needs few tiles at any range', () => {
  for (const r of RANGES_M) {
    const z = zoomFor(50, r)
    const tile = 40075016 * Math.cos(50 * Math.PI / 180) / 2 ** z
    assert.ok(Math.ceil(4 * r / tile) + 1 <= 5, `${r} m → zoom ${z}`)
  }
  assert.equal(roadStyle('ferry', 100), null)
  assert.equal(roadStyle('service', 5000), null)
  assert.equal(roadStyle('primary', 5000), 'main')
})
