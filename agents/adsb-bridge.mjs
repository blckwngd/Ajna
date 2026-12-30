#!/usr/bin/env node
//
// agents/adsb-bridge.mjs — ADS-B-Flugzeug-Bridge für Ajna
//
// Analog zur AIS-Bridge (Schiffe), aber für FLUGZEUGE. icao24 (Transponder-
// Adresse, hex) ist der stabile Identifier; type-Tag "aircraft".
//
// QUELLEN (ADSB_SOURCE, Liste nach Vorrang): lehnt eine ab, übernimmt die nächste
// (lib/aircraft-sources.mjs). Community-Aggregatoren mit v2-API — kein Key,
// UNGEFILTERT inkl. Militär (dbFlags-Bit → state.mil + „Militär"-Layer) —
// oder klassisch OpenSky (OAuth2, serverseitig gefiltert, Credit-Budget):
//   Default: adsbfi,adsblol und mit OpenSky-Zugang zuletzt opensky
//   airplaneslive verlangt seit 2026 einen Schlüssel und lehnt sonst ab.
// Die drei v2-Quellen sind API-kompatibel (gleiche Endpunkt-Form + Felder).
//
// UNTERSCHIEDE zu AIS/POI/Wigle — hier steckt die eigentliche Arbeit:
//
//   • Sichtweite ~50 km (Flugzeuge sind weit oben und schnell). Interest-Areas
//     werden entsprechend GROSSZÜGIG interpretiert: der (kleine, ~500 m)
//     gefuzzte Spielerbereich wird auf einen 50-km-Radius um seine Mitte
//     aufgeblasen.
//
//   • OpenSky ist REST-Poll (kein Push) und HART rate-limitiert. Anonym nur
//     400 "Credits"/Tag (10 s Auflösung), authentifiziert 4000 (5 s). Ein
//     50-km-Kasten ist ~1,3 Quadratgrad → 1 Credit/Abruf. Darum:
//       – gepollt wird NUR, wenn Interessensbereiche aktiv sind (Spieler da),
//       – der Rest-Header X-Rate-Limit-Remaining steuert die Drosselung,
//       – bei knappem Budget / HTTP 429 wird pausiert (Retry-After beachtet).
//
//   • Auth: OpenSky nimmt seit 2025 NUR OAuth2 Client-Credentials
//     (OPENSKY_CLIENT_ID/SECRET → Token, 30 min gültig). Ohne Credentials
//     läuft es ANONYM (Default) — nur mit dem kleineren Budget.
//
//   • Weiche Bewegung trotz seltener Polls: der Agent schreibt pro Flugzeug
//     Geschwindigkeit + Kurs + Steig-/Sinkrate + Messzeitpunkt in state.adsb.
//     Der CLIENT rechnet daraus pro Frame die aktuelle Position voraus
//     (Dead-Reckoning), statt dass der Agent im Sekundentakt schreibt.
//
// Konfiguration (ENV oder .env im CWD):
//   AJNA_URL / AJNA_USER / AJNA_PASS   Ajna-Login (Pflicht — dedizierter Agent-User)
//   ADSB_SOURCE        z. B. „adsbfi,adsblol,opensky" (Default siehe oben)
//   OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET  nur für opensky (sonst anonym)
//   ADSB_CENTER_LAT / ADSB_CENTER_LON  Fallback-Zentrum (Default 50.11, 8.68 — Frankfurt)
//   ADSB_RADIUS_KM     Sichtradius in km (Default: 50)
//   ADSB_POLL_S        Poll-Intervall in s bei aktiven Bereichen (Default: 30;
//                      unter der 10-s-Auflösung anonym sinnlos)
//   ADSB_MAX_AIRCRAFT  Deckel gleichzeitiger Flugzeuge (Default: 200)
//   ADSB_MAX_AREAS     max. Abfrage-Kästen pro Poll (Default: 6; jeder = Credits)
//   ADSB_STALE_TIMEOUT_S  Flugzeuge ohne neue Sichtung entfernen (Default: 120)
//   ADSB_PHOTOS        0 = keine Fotos von airport-data.com (Default: 1)
//   ADSB_MIN_CREDITS   unter so vielen Rest-Credits wird pausiert (Default: 25)
//
// Start:  node agents/adsb-bridge.mjs   bzw.   npm run adsb
// Beenden: Ctrl+C.

import { bootAgent, die, envNum, envInt, envStr, publishManifest, ladeBestand } from './lib/agent-base.mjs'
import { bboxAroundKm, centerOf, flatDistKm, KM_PER_DEG_LAT } from '../client/core/geoMath.js'
import { watchInterestAreas } from '../client/core/interestAreas.js'
import { aircraftPhotos } from './lib/aircraft-photos.mjs'
import { V2_SOURCES, pauseFor, readV2, sourceChain } from './lib/aircraft-sources.mjs'

import { simpleSetup } from './lib/setup-wizard.mjs'
import { yawFuerKursGrad } from '../client/core/yaw.js'

// Login + geschichtete .env (Env > agents/.env.adsb > Root-.env) + System-CA.
// Erststart ohne Pflichtwerte (oder --setup): Mini-Wizard fragt sie ab.
const { ajna } = await bootAgent('adsb', {
  setup: simpleSetup('adsb', {
    required: ['AJNA_USER', 'AJNA_PASS'],
    optional: ['AJNA_URL', 'OPENSKY_CLIENT_ID', 'OPENSKY_CLIENT_SECRET'],
  }),
})

const OS_CLIENT_ID     = envStr('OPENSKY_CLIENT_ID')
const OS_CLIENT_SECRET = envStr('OPENSKY_CLIENT_SECRET')
const CENTER_LAT = envNum('ADSB_CENTER_LAT', 50.11)
const CENTER_LON = envNum('ADSB_CENTER_LON', 8.68)
const RADIUS_KM  = envNum('ADSB_RADIUS_KM', 50)
const POLL_MS    = envNum('ADSB_POLL_S', 30) * 1000
const MAX_AIRCRAFT = envInt('ADSB_MAX_AIRCRAFT', 200)
const MAX_AREAS    = envInt('ADSB_MAX_AREAS', 6)
const STALE_MS   = envNum('ADSB_STALE_TIMEOUT_S', 120) * 1000
const MIN_CREDITS = envInt('ADSB_MIN_CREDITS', 25)

const OS_STATES_URL = 'https://opensky-network.org/api/states/all'
const OS_TOKEN_URL  = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'

// ─── Datenquelle ───────────────────────────────────────────────────────────
// v2-Quellen: Punkt+Radius (nautische Meilen), Antwort { ac: [...] } mit
// einheitlichen Feldnamen (hex/flight/t/r/alt_*/gs/track/*_rate/dbFlags).
const SOURCES = { ...V2_SOURCES, opensky: { label: 'OpenSky' } }
const UA = { 'User-Agent': 'ajna-adsb-bridge/1.0' }
const AUTHED = !!(OS_CLIENT_ID && OS_CLIENT_SECRET)
const SOURCE_KEYS = (envStr('ADSB_SOURCE') || (AUTHED ? 'adsbfi,adsblol,opensky' : 'adsbfi,adsblol'))
  .toLowerCase().split(',').map(k => k.replace(/[^a-z]/g, '')).filter(Boolean)
for (const k of SOURCE_KEYS) if (!SOURCES[k]) die(`ADSB_SOURCE="${k}" unbekannt — erlaubt: ${Object.keys(SOURCES).join(' | ')}`)
const SOURCE_LABELS = SOURCE_KEYS.map(k => SOURCES[k].label).join(', ')
const sources = sourceChain(SOURCE_KEYS)
const photos = envInt('ADSB_PHOTOS', 1) ? aircraftPhotos() : null

console.log(`[adsb] Quellen ${SOURCE_LABELS} · Zentrum ${CENTER_LAT.toFixed(3)}, ${CENTER_LON.toFixed(3)} · Radius ${RADIUS_KM} km · Poll ${(POLL_MS/1000)|0} s`)
console.log(`[adsb] max ${MAX_AIRCRAFT} Flugzeuge${SOURCE_KEYS.includes('opensky') ? ` · OpenSky ${AUTHED ? 'mit Zugang' : 'anonym'}, Budget-Puffer ${MIN_CREDITS} Credits` : ''}`)

if (await publishManifest(ajna, {
  // source bleibt "opensky" als STABILE Agent-Identität (Filter-Auswahlen,
  // Interest-Area-Quellen, bestehende Objekte) — die tatsächliche Datenquelle
  // ist per ADSB_SOURCE wählbar und steht in state.provider/Beschreibung.
  source: 'opensky',
  agent_name: 'ADS-B-Bridge',
  description: `Flugzeuge via ${SOURCE_LABELS} im Radius ${RADIUS_KM} km`,
  // Unbegrenztes Render-Budget: sonst zeigt der Client nur die 50 kamera-
  // nächsten (DEFAULT_RENDER_BUDGET) und cullt den Rest per Distanz — bei
  // Flugzeugen ist aber gerade die Weitsicht der Punkt. Die Gesamtzahl deckelt
  // ohnehin ADSB_MAX_AIRCRAFT.
  render_budget: -1,   // unbegrenzt — Flugzeuge sind naturgemaess weit weg
  layers: [
    { key: 'all', label: 'Alle Flugzeuge', mode: 'live', predicate: null },
    { key: 'mil', label: 'Militär', predicate: { field: 'state.mil', equals: true } },
  ]
})) console.log('[ajna] manifest aktualisiert')

// ─── In-Memory: icao24 → { objectId, name, lastSeenMs, inflight } ─────────
const planes = new Map()
const bootMs = Date.now()
for (const obj of await ladeBestand(ajna, { tag: 'adsb', warn: console.warn })) {
  if (obj.type !== 'aircraft') continue
  const icao = obj.state?.icao24
  if (icao) planes.set(String(icao), { objectId: obj.id, name: obj.name, lastSeenMs: bootMs, inflight: false })
}
console.log(`[ajna] ${planes.size} vorhandene Flugzeuge geladen`)

// ─── OAuth2 (optional) ────────────────────────────────────────────────────
// Client-Credentials-Flow; Token 30 min gültig → mit Puffer vorher erneuern.
let token = null, tokenExp = 0
async function getToken() {
  if (!AUTHED) return null
  if (token && Date.now() < tokenExp - 60_000) return token
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: OS_CLIENT_ID,
    client_secret: OS_CLIENT_SECRET
  })
  const r = await fetch(OS_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  })
  if (!r.ok) throw new Error(`OAuth2 ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`)
  const j = await r.json()
  token = j.access_token
  tokenExp = Date.now() + (Number(j.expires_in) || 1800) * 1000
  console.log('[adsb] OAuth2-Token erneuert')
  return token
}

// Aktive Interessensbereiche → 50-km-Abfragekästen um ihre Mittelpunkte.
// Nahe beieinander liegende Bereiche kollabieren auf denselben Kasten (dedupe
// über die gerundete Mitte), damit nicht jeder Spieler einen eigenen Credit
// kostet. Ohne Bereiche: Fallback-Zentrum. (Geo-Mathe: client/core/geoMath.js)
function boxesFrom(areas) {
  if (!areas.length) return { boxes: [bboxAroundKm(CENTER_LAT, CENTER_LON, RADIUS_KM)], fromAreas: false }

  const seen = new Set(); const boxes = []
  for (const a of areas) {
    const { lat: cLat, lon: cLon } = centerOf(a)
    // Auf ~halben Radius runden → benachbarte Spieler teilen sich einen Kasten.
    const key = `${(cLat / (RADIUS_KM / KM_PER_DEG_LAT / 2)).toFixed(0)}:${(cLon / (RADIUS_KM / KM_PER_DEG_LAT / 2)).toFixed(0)}`
    if (seen.has(key)) continue
    seen.add(key)
    boxes.push(bboxAroundKm(cLat, cLon, RADIUS_KM))
    if (boxes.length >= MAX_AREAS) break
  }
  return { boxes, fromAreas: true }
}

// ─── OpenSky-Abfrage ───────────────────────────────────────────────────────
let creditsLeft = null     // aus X-Rate-Limit-Remaining

async function fetchBox(box) {
  const params = new URLSearchParams({
    lamin: String(box.latMin), lomin: String(box.lonMin),
    lamax: String(box.latMax), lomax: String(box.lonMax)
  })
  const headers = { 'User-Agent': 'ajna-adsb-bridge' }
  const tk = await getToken().catch(err => { console.warn(`[adsb] Token: ${err?.message || err}`); return null })
  if (tk) headers.Authorization = `Bearer ${tk}`

  const r = await fetch(`${OS_STATES_URL}?${params}`, { headers, signal: AbortSignal.timeout(15_000) })
  const rem = r.headers.get('x-rate-limit-remaining')
  if (rem !== null && Number.isFinite(Number(rem))) creditsLeft = Number(rem)

  if (r.status === 401 && AUTHED) { token = null; throw new Error('401 — Token abgelaufen, wird erneuert') }
  if (!r.ok) refuse('opensky', r)

  const data = await r.json()
  return Array.isArray(data?.states) ? { states: data.states, time: data.time } : { states: [], time: null }
}

// State-Vektor (18 Felder) → handliches Objekt. Nur mit gültiger Position.
function parseState(s) {
  const lon = s[5], lat = s[6]
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  return {
    icao24: String(s[0] || '').trim(),
    callsign: (s[1] || '').trim(),
    country: s[2] || '',
    reg: null, typeCode: null, mil: false,
    lat, lon,
    altitude: Number.isFinite(s[13]) ? s[13] : (Number.isFinite(s[7]) ? s[7] : 0), // geo bevorzugt, sonst baro
    onGround: !!s[8],
    velocity: Number.isFinite(s[9]) ? s[9] : 0,       // m/s über Grund
    track: Number.isFinite(s[10]) ? s[10] : 0,        // Grad, CW von Nord
    vrate: Number.isFinite(s[11]) ? s[11] : 0,        // m/s, + = steigen
    category: Number.isFinite(s[17]) ? s[17] : null
  }
}

// v2-Datensatz (adsb.lol/adsb.fi/airplanes.live) → dasselbe handliche Objekt.
// Einheiten dort: Fuß, Knoten, ft/min — hier alles in Meter/(m/s) normiert.
function parseV2(p, nowMs) {
  const lat = Number(p.lat), lon = Number(p.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const ground = p.alt_baro === 'ground'
  const altFt = Number.isFinite(p.alt_geom) ? p.alt_geom : (Number.isFinite(p.alt_baro) ? p.alt_baro : 0)
  const rateFtMin = Number.isFinite(p.geom_rate) ? p.geom_rate : (Number.isFinite(p.baro_rate) ? p.baro_rate : 0)
  const seenS = Number.isFinite(p.seen_pos) ? p.seen_pos : (Number.isFinite(p.seen) ? p.seen : 0)
  return {
    icao24: String(p.hex || '').trim().toLowerCase(),
    callsign: String(p.flight || '').trim(),
    country: '',
    reg: String(p.r || '').trim() || null,           // Registrierung (z. B. D-ABCD)
    typeCode: String(p.t || '').trim() || null,      // Muster (z. B. A320)
    mil: (Number(p.dbFlags) & 1) === 1,              // dbFlags-Bit 0 = Militär
    lat, lon,
    altitude: ground ? 0 : altFt * 0.3048,
    onGround: ground,
    velocity: (Number(p.gs) || 0) * 0.514444,        // kn → m/s
    track: Number.isFinite(p.track) ? p.track : 0,
    vrate: rateFtMin * 0.00508,                      // ft/min → m/s
    category: typeof p.category === 'string' ? p.category : null,
    measuredAt: nowMs - seenS * 1000,
  }
}

/** A feed said no: leave it alone for as long as it asks. */
function refuse(key, r) {
  const ms = pauseFor(r.status, r.headers)
  sources.pause(key, ms)
  throw new Error(`HTTP ${r.status}, Pause ${Math.round(ms / 60_000)} min`)
}

// Quellen-agnostischer Abruf: normierte Flugzeuge inkl. measuredAt und provider.
async function fetchFrom(key, box) {
  if (key === 'opensky') {
    const res = await fetchBox(box)   // OpenSky (BBOX, Token, Credits)
    if (creditsLeft !== null && creditsLeft < MIN_CREDITS) sources.pause(key, 15 * 60_000)
    const t = res.time ? res.time * 1000 : Date.now()
    return res.states.map(parseState).filter(Boolean).map(a => ({ ...a, measuredAt: t, provider: key }))
  }
  const nm = Math.max(1, Math.min(250, Math.ceil(RADIUS_KM / 1.852)))
  const r = await fetch(SOURCES[key].url(box.cLat.toFixed(4), box.cLon.toFixed(4), nm), { headers: UA, signal: AbortSignal.timeout(15_000) })
  if (!r.ok) refuse(key, r)
  const { list, nowMs } = readV2(await r.json())
  return list.map(p => parseV2(p, nowMs)).filter(Boolean).map(a => ({ ...a, provider: key }))
}

/** Ask the feeds in order. @returns {Promise<object[]|null>} null = none answered */
async function fetchAircraft(box) {
  for (let key = sources.current(); key; key = sources.current()) {
    try { return await fetchFrom(key, box) }
    catch (err) {
      console.warn(`[adsb] ${SOURCES[key].label}: ${err?.message || err}`)
      if (sources.current() === key) sources.pause(key, 60_000)   // network trouble
    }
  }
  return null
}

function describe(a) {
  const parts = [
    a.callsign ? `Flug ${a.callsign}` : `Flugzeug ${a.icao24}`,
    a.onGround ? 'am Boden' : `${Math.round(a.altitude)} m`,
    `${Math.round(a.velocity * 3.6)} km/h`,
  ]
  if (a.mil) parts.push('MILITÄR')
  if (a.typeCode) parts.push(a.typeCode)
  if (a.reg) parts.push(a.reg)
  if (a.country) parts.push(a.country)
  parts.push(`ICAO ${a.icao24}`)
  return parts.join(' · ') + ` (Quelle: ${SOURCES[a.provider].label})`
}

// Kompasskurs (Grad, CW von Nord) → Babylon-Yaw.
//
// Die Umrechnung liegt in client/core/yaw.js — sie ist eine RENDER-Konvention
// und gehört dorthin, wo gezeichnet wird. Hier stand `h − π/2`, gestimmt gegen
// die UNGEKIPPTE Achsenlage (Z = Nord), die es nicht gibt: die Szene läuft mit
// invertNorthSouth (Nord = −Z). Aufgefallen war es nie, weil diese Objekte als
// Emoji-Tafel mit Kugel gezeichnet werden — eine Kugel hat keine Vorderseite.
// Sobald ein Schiff ein Modell bekommt, zählt es.
const degToYaw = deg => yawFuerKursGrad(deg)

// ─── Reconcile ─────────────────────────────────────────────────────────────
async function tick(areas) {
  const now = Date.now()
  if (!sources.current()) return                      // alle Quellen in Pause

  const { boxes, fromAreas } = boxesFrom(areas)

  // Alle Kästen abfragen, per icao24 vereinen. Distanz zum nächsten Kasten-
  // Zentrum merken → für den MAX_AIRCRAFT-Deckel (nächste zuerst).
  const byIcao = new Map()
  let answered = false
  for (const [i, box] of boxes.entries()) {
    if (i) await new Promise(done => setTimeout(done, 1100))   // the feeds allow one request a second
    const list = await fetchAircraft(box)
    if (!list) break
    answered = true
    for (const a of list) {
      if (!a.icao24) continue
      const d = flatDistKm(box.cLat, box.cLon, a.lat, a.lon)
      const prev = byIcao.get(a.icao24)
      if (!prev || d < prev._d) { a._d = d; byIcao.set(a.icao24, a) }
    }
  }

  if (!answered) return
  let list = Array.from(byIcao.values())
  const total = list.length
  if (list.length > MAX_AIRCRAFT) {
    list.sort((x, y) => x._d - y._d)
    list = list.slice(0, MAX_AIRCRAFT)
  }
  console.log(`[adsb] ${total} Flugzeuge aus ${[...new Set(list.map(a => SOURCES[a.provider].label))].join(', ') || SOURCE_LABELS} (${fromAreas ? `${boxes.length} Bereich(e)` : 'Zentrum'})${total > list.length ? `, auf ${list.length} gedeckelt` : ''}${creditsLeft !== null ? ` · ${creditsLeft} Credits übrig` : ''}`)

  photos?.keepOnly(new Set(list.map(a => a.icao24)))
  const seen = new Set()
  let created = 0, updated = 0, failed = 0
  for (const a of list) {
    seen.add(a.icao24)
    const plane = planes.get(a.icao24)
    if (plane) plane.lastSeenMs = now

    // state.adsb trägt die Extrapolations-Parameter für den Client:
    //   v = Bodengeschwindigkeit (m/s), trk = Kurs (Grad), vrate = Steigrate,
    //   t = Messzeitpunkt (epoch ms), lat0/lon0/alt0 = Position DAZU.
    const state = {
      // source = stabile Agent-Identität für Filter/Interest-Areas (Manifest-
      // Key, historisch "opensky") — die echte Datenquelle steht in provider.
      source: 'opensky', provider: a.provider, icao24: a.icao24,
      callsign: a.callsign || null, country: a.country || null,
      registration: a.reg || null, type_code: a.typeCode || null,
      ...(a.mil ? { mil: true } : {}),     // Militär-Flag (v2-Quellen, dbFlags)
      on_ground: a.onGround, category: a.category,
      ...photos?.get(a.icao24),            // photo, photo_by, photo_link once looked up
      altitude_ref: 'msl',                 // Flughöhe ist über Meeresspiegel
      adsb: { v: a.velocity, trk: a.track, vrate: a.vrate, t: a.measuredAt, lat0: a.lat, lon0: a.lon, alt0: a.altitude }
    }
    const name = a.callsign || `✈ ${a.icao24}`

    if (!plane) {
      const slot = { objectId: null, name, lastSeenMs: now, inflight: true }
      planes.set(a.icao24, slot)
      try {
        const obj = await ajna.createObject({
          name, type: 'aircraft', description: describe(a),
          lat: a.lat, lon: a.lon, altitude: a.altitude,
          rotation: { x: 0, y: degToYaw(a.track), z: 0 },
          // Großer, gut auffindbarer Platzhalter — KEIN Modell. Karte: ✈️ +
          // Name (emojiOf gewinnt in markerIconFor). AR: schwebende Kugel, weit
          // größer als ein echtes Flugzeug (~60 m) → aus der Distanz sichtbar.
          // Eine Kugel ist symmetrisch, braucht also kein Billboard.
          appearance: {
            // Militär oliv statt blau — Karte färbt das Flugzeug-SVG (colorOf).
            emoji: '✈️', color: a.mil ? '#7a8b3f' : '#39a0ff',
            ar: { shape: 'sphere', diameter: 120, opacity: 0.55 }
          },
          state
        })
        slot.objectId = obj.id
        created++
      } catch (err) {
        planes.delete(a.icao24)
        failed++
        console.warn(`[ajna] create ${a.icao24} fehlgeschlagen: ${err?.response?.data?.message || err?.message || err}`)
      } finally {
        if (planes.has(a.icao24)) planes.get(a.icao24).inflight = false
      }
      continue
    }

    if (!plane.objectId || plane.inflight) continue
    plane.inflight = true
    try {
      const patch = { lat: a.lat, lon: a.lon, altitude: a.altitude, rotation: { x: 0, y: degToYaw(a.track), z: 0 }, state }
      if (name !== plane.name) { patch.name = name; plane.name = name }
      await ajna.updateObject(plane.objectId, patch)
      updated++
    } catch (err) {
      failed++
      if (err?.status === 404) planes.delete(a.icao24)   // someone removed it, the next poll makes a new one
      console.warn(`[ajna] update ${a.icao24} fehlgeschlagen: ${err?.response?.data?.message || err?.message || err}`)
    } finally {
      plane.inflight = false
    }
  }
  if (created || failed) console.log(`[adsb] ${created} neu, ${updated} aktualisiert, ${failed} Fehler — Bestand ${planes.size}`)
}

// ─── Stale-Cleanup: Flugzeuge, die den Bereich verlassen haben / gelandet ──
async function cleanup() {
  const cutoff = Date.now() - STALE_MS
  for (const [icao, plane] of planes) {
    if (!plane.objectId || plane.inflight) continue
    if (plane.lastSeenMs > cutoff) continue
    plane.inflight = true
    try {
      await ajna.deleteObject(plane.objectId)
      planes.delete(icao)
      console.log(`[ajna] − ${plane.name} (${icao}) stale — entfernt`)
    } catch (err) {
      if (err?.status === 404) { planes.delete(icao); continue }   // already gone
      plane.inflight = false
      console.warn(`[ajna] cleanup ${icao} fehlgeschlagen: ${err?.message || err}`)
    }
  }
}

// ─── Loops ─────────────────────────────────────────────────────────────────
// Area-Watcher = Poll-Takt: liefert pro Tick die aktiven Interessensbereiche
// (Fallback-Zentrum entscheidet boxesFrom). Kein maxAreas hier — adsb deckelt
// selbst NACH dem Dedupe (sonst fielen Bereiche weg, die ohnehin kollabieren).
const areaWatch = watchInterestAreas(ajna, 'opensky', { intervalMs: POLL_MS }, tick)
setInterval(() => cleanup().catch(err => console.warn(`[adsb] cleanup: ${err?.message || err}`)), 30_000)
await areaWatch.first
console.log('[adsb] bereit. (Strg+C zum Beenden)')
