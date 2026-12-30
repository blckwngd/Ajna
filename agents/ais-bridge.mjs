#!/usr/bin/env node
//
// agents/ais-bridge.mjs — AIS-Realtime-Bridge für Ajna
//
// Verbindet sich gegen aisstream.io (WebSocket-API für AIS-Schiffspositionen),
// filtert per BoundingBox auf einen Radius um eine Center-Position, und
// legt für jedes gesichtete Schiff ein Ajna-Objekt an bzw. aktualisiert es.
// MMSI ist der stabile Identifier — Lookup geschieht via `state.mmsi` auf
// dem Ajna-Record, type-Tag "ship" hilft beim initialen Sweep nach Boot.
//
// Konfiguration via Umgebungsvariablen (oder `.env` im CWD):
//
//   AISSTREAM_API_KEY      Pflicht — Key von https://aisstream.io
//   AIS_CENTER_LAT         Center-Latitude  (Default: 53.5511 — Hamburg)
//   AIS_CENTER_LON         Center-Longitude (Default: 9.9937)
//   AIS_RADIUS_KM          Radius in km     (Default: 10)
//   AIS_UPDATE_INTERVAL_S  Min. Sekunden zwischen PB-Updates pro Schiff
//                          (Default: 5)
//   AIS_STALE_TIMEOUT_S    Schiffe, die so lange keine Message mehr
//                          gesendet haben, werden aus PB entfernt
//                          (Default: 600 = 10 Minuten). Greift typischerweise
//                          dann, wenn ein Schiff die BoundingBox verlassen
//                          hat — aisstream hört dann auf, Reports dafür
//                          durchzureichen.
//
//   AJNA_URL   PocketBase-URL  (Default: http://127.0.0.1:8090)
//   AJNA_USER  Pflicht — dedizierter PB-User für den Agent
//   AJNA_PASS  Pflicht
//
// Hinweis zur Sichtbarkeit: die Schiffs-Objekte gehören initial nur dem
// Agent-User. Damit andere Spieler sie sehen, im PB-Profil dieses Users
// `default_permissions` setzen (z. B. `subject_type=authenticated, rights=[view]`),
// dann werden neue Schiffs-Records automatisch mit dieser ACE materialisiert.
//
// Start:
//   node agents/ais-bridge.mjs
//   bzw. via npm-Script:
//   npm run ais
//
// Beenden: Ctrl+C.

import WebSocket from 'ws'
import { bootAgent, die, envNum, envInt, envStr, publishManifest, ladeBestand } from './lib/agent-base.mjs'
import { bboxAroundKm } from '../client/core/geoMath.js'
import { watchInterestAreas } from '../client/core/interestAreas.js'

import { simpleSetup } from './lib/setup-wizard.mjs'
import { yawFuerKursGrad } from '../client/core/yaw.js'

// Login + geschichtete .env (Env > agents/.env.ais > Root-.env) + System-CA.
// Erststart ohne Pflichtwerte (oder --setup): Mini-Wizard fragt sie ab.
const { ajna } = await bootAgent('ais', {
  require: ['AISSTREAM_API_KEY'],
  setup: simpleSetup('ais', { required: ['AJNA_USER', 'AJNA_PASS', 'AISSTREAM_API_KEY'], optional: ['AJNA_URL'] }),
})

const AIS_KEY   = envStr('AISSTREAM_API_KEY')
const CENTER_LAT = envNum('AIS_CENTER_LAT', 53.5511)
const CENTER_LON = envNum('AIS_CENTER_LON', 9.9937)
const RADIUS_KM  = envNum('AIS_RADIUS_KM', 10)
const UPDATE_INTERVAL_MS = envNum('AIS_UPDATE_INTERVAL_S', 5) * 1000
const STALE_TIMEOUT_MS   = envNum('AIS_STALE_TIMEOUT_S', 600) * 1000
const CLEANUP_INTERVAL_MS = 30 * 1000

if (RADIUS_KM <= 0) die('Ungültiger Radius')

// ───────────────────────────────────────────────────────────────────────
//  BoundingBox berechnen (Quadrat um Center, das den Kreis-Radius enthält)
// ───────────────────────────────────────────────────────────────────────

const BB = bboxAroundKm(CENTER_LAT, CENTER_LON, RADIUS_KM)
const BBOX = [
  [BB.latMin, BB.lonMin],
  [BB.latMax, BB.lonMax]
]

console.log(`[ais] center: ${CENTER_LAT.toFixed(4)}, ${CENTER_LON.toFixed(4)}  radius: ${RADIUS_KM} km`)
console.log(`[ais] bbox SW: ${BBOX[0][0].toFixed(4)}, ${BBOX[0][1].toFixed(4)}`)
console.log(`[ais] bbox NE: ${BBOX[1][0].toFixed(4)}, ${BBOX[1][1].toFixed(4)}`)
console.log(`[ais] throttle: ${(UPDATE_INTERVAL_MS / 1000).toFixed(1)} s pro Schiff`)
console.log(`[ais] stale timeout: ${(STALE_TIMEOUT_MS / 1000).toFixed(0)} s`)

// ───────────────────────────────────────────────────────────────────────
//  Agent-Manifest publishen — damit der Client im FilterDialog weiß,
//  was dieser Agent anbietet. AIS hat (V1) nur einen "all"-Layer; eine
//  feinere Aufschlüsselung nach Schiffstyp könnte später aus
//  ShipStaticData.Type abgeleitet werden.
// ───────────────────────────────────────────────────────────────────────
if (await publishManifest(ajna, {
  source: 'aisstream',
  agent_name: 'AIS-Bridge',
  description: `Schiffe via aisstream.io im Radius ${RADIUS_KM} km um ${CENTER_LAT.toFixed(3)}, ${CENTER_LON.toFixed(3)}`,
  layers: [
    { key: 'all', label: 'Alle Schiffe', mode: 'live', predicate: null }
  ]
})) console.log('[ajna] manifest aktualisiert')

/**
 * In-Memory-Map: MMSI → Schiffs-State
 *  - objectId:     Ajna-Record-ID
 *  - lastUpdateMs: Timestamp des letzten PB-Updates (für Throttle)
 *  - lastSeenMs:   Timestamp der letzten AIS-Message überhaupt (für Cleanup)
 *  - name:         Anzeigename
 *  - lat/lon:      letzte gespeicherte Position
 *  - inflight:     true während eines laufenden PB-Calls (verhindert Race)
 */
const ships = new Map()

// Beim Boot zählt jedes vorhandene Schiff als "frisch gesehen", damit
// das Cleanup nicht direkt nach Start alles wegräumt, was schon vor dem
// Restart drin war. AIS-Reports innerhalb der ersten STALE_TIMEOUT_S
// halten die Records dann am Leben.
const bootMs = Date.now()
for (const obj of await ladeBestand(ajna, { tag: 'ais', warn: console.warn })) {
  if (obj.type !== 'ship') continue
  const mmsi = obj.state?.mmsi
  if (!mmsi) continue
  ships.set(String(mmsi), {
    objectId: obj.id,                // composite ID, vom Manager geroutet
    lastUpdateMs: 0,
    lastSeenMs: bootMs,
    name: obj.name || `MMSI ${mmsi}`,
    lat: obj.lat,
    lon: obj.lon,
    inflight: false
  })
}
console.log(`[ajna] ${ships.size} vorhandene Schiffe geladen`)

// ───────────────────────────────────────────────────────────────────────
//  WebSocket-Verbindung mit Reconnect
// ───────────────────────────────────────────────────────────────────────

const AIS_WS_URL = 'wss://stream.aisstream.io/v0/stream'
const MAX_AREAS = envInt('AIS_MAX_AREAS', 12)
const AREA_REFRESH_MS = envNum('AIS_AREA_REFRESH_S', 60) * 1000
let ws = null
let reconnectMs = 1000
let lastBoxesKey = null
const MAX_RECONNECT_MS = 60000

// aisstream-BBOX-Format: [[swLat,swLon],[neLat,neLon]]. Demand-getrieben aus
// den aktiven Interessensbereichen; ohne Bereiche → konfiguriertes Zentrum.
const boxesFrom = (areas) => areas.length
  ? areas.map(a => [[a.latMin, a.lonMin], [a.latMax, a.lonMax]])
  : [BBOX]

// Letzter Watcher-Stand — der on-open-Handler braucht die Boxen synchron.
let currentBoxes = [BBOX]

function sendSubscription(boxes) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false
  ws.send(JSON.stringify({
    APIKey: AIS_KEY, BoundingBoxes: boxes,
    FilterMessageTypes: ['PositionReport', 'ShipStaticData']
  }))
  lastBoxesKey = JSON.stringify(boxes)
  return true
}

function connect() {
  ws = new WebSocket(AIS_WS_URL)

  ws.addEventListener('open', () => {
    console.log('[ws] verbunden, sende Subscription')
    reconnectMs = 1000
    sendSubscription(currentBoxes)
    console.log(`[ais] abonniert: ${currentBoxes.length} Box(en) (${lastBoxesKey === JSON.stringify([BBOX]) ? 'Zentrum' : 'interest-areas'})`)
  })

  ws.addEventListener('message', ev => {
    let msg
    try { msg = JSON.parse(ev.data) }
    catch { return }
    handleMessage(msg).catch(err =>
      console.warn(`[handle] ${err?.message || err}`)
    )
  })

  ws.addEventListener('close', ev => {
    console.warn(`[ws] geschlossen (code=${ev.code}), reconnect in ${reconnectMs} ms`)
    setTimeout(() => {
      reconnectMs = Math.min(reconnectMs * 2, MAX_RECONNECT_MS)
      connect()
    }, reconnectMs)
  })

  ws.addEventListener('error', err => {
    console.error('[ws] error:', err?.message || err?.type || err)
  })
}

// ───────────────────────────────────────────────────────────────────────
//  Message-Handling
// ───────────────────────────────────────────────────────────────────────

async function handleMessage(msg) {
  // Manche Fehlermeldungen kommen als reine String-Felder (Auth-Issues etc.)
  if (msg.error) {
    console.error('[ais] Server-Fehler:', msg.error)
    return
  }
  // Doku-Inkonsistenz: die Seite schreibt "Metadata", die offiziellen
  // Sample-Clients + der Wire-Stream nutzen "MetaData". Robust gegen beides.
  const meta = msg.MetaData || msg.Metadata || {}
  const mmsi = String(meta.MMSI || msg.Message?.PositionReport?.UserID || msg.Message?.ShipStaticData?.UserID || '')

  // Egal welche Message-Art: solange wir eine MMSI haben, sehen wir
  // das Schiff aktiv → lastSeenMs auffrischen, damit das Cleanup
  // jegliche Lebenszeichen berücksichtigt (auch ShipStaticData etc.).
  if (mmsi) {
    const existing = ships.get(mmsi)
    if (existing) existing.lastSeenMs = Date.now()
  }

  if (msg.MessageType === 'PositionReport')   return handlePosition(msg, meta, mmsi)
  if (msg.MessageType === 'ShipStaticData')   return handleStatic(msg, meta, mmsi)
}

async function handlePosition(msg, meta, mmsi) {
  if (!mmsi) return

  const lat = meta.latitude  ?? msg.Message?.PositionReport?.Latitude
  const lon = meta.longitude ?? msg.Message?.PositionReport?.Longitude
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return

  // Heading: TrueHeading (511 = unbekannt) bevorzugt, sonst Cog (Course
  // over Ground). Beides in Grad, 0 = Nord, im Uhrzeigersinn.
  const trueHeading = msg.Message?.PositionReport?.TrueHeading
  const cog         = msg.Message?.PositionReport?.Cog
  const heading = (Number.isFinite(trueHeading) && trueHeading !== 511)
    ? trueHeading
    : (Number.isFinite(cog) ? cog : 0)

  // Speed over ground arrives in knots; 102.3 means "not available".
  const sog = Number(msg.Message?.PositionReport?.Sog)
  const state = {
    mmsi, course: heading, source: 'aisstream',
    speed_mps: Number.isFinite(sog) && sog < 102.3 ? Math.round(sog * 51.4444) / 100 : null,
  }

  const shipName = (meta.ShipName || '').trim()
  const name = shipName || `MMSI ${mmsi}`
  const ship = ships.get(mmsi)
  const now = Date.now()

  if (!ship) {
    // Neu — Slot reservieren, damit parallele Reports nicht doppelt anlegen.
    // lastSeenMs sofort gesetzt, damit Cleanup einen frischen Eintrag
    // garantiert nicht direkt wegräumt.
    const slot = {
      objectId: null, lastUpdateMs: 0, lastSeenMs: now,
      name, lat, lon, inflight: true
    }
    ships.set(mmsi, slot)
    try {
      const obj = await ajna.createObject({
        name,
        type: 'ship',
        description: `Schiff · MMSI ${mmsi} · Live-Position via aisstream.io (AIS).`,
        lat, lon, altitude: 0,
        rotation: { x: 0, y: degToYaw(heading), z: 0 },
        state
      })
      slot.objectId = obj.id
      slot.lastUpdateMs = now
      console.log(`[ajna] + ${name} (MMSI ${mmsi}) → ${obj.id}`)
    } catch (err) {
      ships.delete(mmsi)  // damit der nächste Report einen Retry triggert
      console.warn(`[ajna] create MMSI ${mmsi} fehlgeschlagen: ${err?.response?.data?.message || err?.message || err}`)
    } finally {
      if (ships.has(mmsi)) ships.get(mmsi).inflight = false
    }
    return
  }

  if (!ship.objectId) return                              // create läuft noch
  if (ship.inflight) return                               // letzter update läuft
  if (now - ship.lastUpdateMs < UPDATE_INTERVAL_MS) return // throttle

  // Name nachpflegen, wenn aisstream einen neuen Wert liefert (z. B. erst
  // nach mehreren PositionReports oder nach einem ShipStaticData-Update).
  const patch = {
    lat, lon,
    rotation: { x: 0, y: degToYaw(heading), z: 0 },
    state
  }
  if (shipName && shipName !== ship.name) {
    patch.name = shipName
  }

  ship.inflight = true
  try {
    await ajna.updateObject(ship.objectId, patch)
    ship.lastUpdateMs = now
    ship.lat = lat
    ship.lon = lon
    if (patch.name) {
      console.log(`[ajna] ~ MMSI ${mmsi}: ${ship.name} → ${patch.name}`)
      ship.name = patch.name
    }
  } catch (err) {
    console.warn(`[ajna] update MMSI ${mmsi} fehlgeschlagen: ${err?.response?.data?.message || err?.message || err}`)
  } finally {
    ship.inflight = false
  }
}

async function handleStatic(msg, meta, mmsi) {
  const ship = ships.get(mmsi)
  if (!ship?.objectId) return

  // Schiffsname: ShipStaticData.Name ist die kanonische Quelle (siehe Doku);
  // MetaData.ShipName als Fallback.
  const newName = (msg.Message?.ShipStaticData?.Name || meta.ShipName || '').trim()
  if (!newName || newName === ship.name) return

  try {
    await ajna.updateObject(ship.objectId, { name: newName })
    console.log(`[ajna] ~ MMSI ${mmsi}: ${ship.name} → ${newName}`)
    ship.name = newName
  } catch (err) {
    console.warn(`[ajna] rename MMSI ${mmsi} fehlgeschlagen: ${err?.message || err}`)
  }
}

// ───────────────────────────────────────────────────────────────────────
//  Cleanup — Schiffe, die aus der BoundingBox raus oder offline sind,
//  hören einfach auf zu senden. Nach STALE_TIMEOUT_MS räumen wir den
//  Ajna-Record + den Map-Eintrag ab.
// ───────────────────────────────────────────────────────────────────────

async function cleanupStaleShips() {
  const now = Date.now()
  const cutoff = now - STALE_TIMEOUT_MS
  for (const [mmsi, ship] of ships) {
    if (!ship.objectId) continue       // create läuft / fehlgeschlagen
    if (ship.inflight) continue        // gerade ein Update unterwegs → nicht stale
    if (ship.lastSeenMs > cutoff) continue

    ship.inflight = true
    try {
      await ajna.deleteObject(ship.objectId)
      ships.delete(mmsi)
      const ageS = Math.round((now - ship.lastSeenMs) / 1000)
      console.log(`[ajna] − ${ship.name} (MMSI ${mmsi}) stale ${ageS}s — entfernt`)
    } catch (err) {
      if (err?.status === 404) { ships.delete(mmsi); continue }   // already gone
      // Map-Eintrag stehen lassen; nächster Cleanup-Tick retried.
      ship.inflight = false
      console.warn(`[ajna] cleanup MMSI ${mmsi} fehlgeschlagen: ${err?.message || err}`)
    }
  }
}

setInterval(() => {
  cleanupStaleShips().catch(err =>
    console.warn(`[cleanup] tick error: ${err?.message || err}`)
  )
}, CLEANUP_INTERVAL_MS)

// Kompasskurs (Grad, CW von Nord) → Babylon-Yaw.
//
// Die Umrechnung liegt in client/core/yaw.js — sie ist eine RENDER-Konvention
// und gehört dorthin, wo gezeichnet wird. Hier stand `h − π/2`, gestimmt gegen
// die UNGEKIPPTE Achsenlage (Z = Nord), die es nicht gibt: die Szene läuft mit
// invertNorthSouth (Nord = −Z). Aufgefallen war es nie, weil diese Objekte als
// Emoji-Tafel mit Kugel gezeichnet werden — eine Kugel hat keine Vorderseite.
// Sobald ein Schiff ein Modell bekommt, zählt es.
const degToYaw = deg => yawFuerKursGrad(deg)

// Subscription periodisch an die aktiven Bereiche anpassen (Spieler bewegen
// sich / kommen + gehen). Nur neu senden, wenn sich die BBOX-Menge ändert.
const areaWatch = watchInterestAreas(ajna, 'aisstream',
  { intervalMs: AREA_REFRESH_MS, maxAreas: MAX_AREAS },
  (areas) => {
    currentBoxes = boxesFrom(areas)
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (JSON.stringify(currentBoxes) !== lastBoxesKey && sendSubscription(currentBoxes)) {
      console.log(`[ais] Subscription aktualisiert: ${currentBoxes.length} Box(en)`)
    }
  })

// ───────────────────────────────────────────────────────────────────────
//  Start — erst die Areas einmal laden, dann verbinden.
// ───────────────────────────────────────────────────────────────────────

await areaWatch.first
connect()
