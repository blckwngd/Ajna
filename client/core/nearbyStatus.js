// nearbyStatus — the one line the persistent Android notification shows while
// Ajna runs in the background: the nearest object and how many objects lie
// within NEARBY_RADIUS_M, honouring the content filters — and how many servers
// are connected right now, so a dropped connection shows without opening the app.
//
// Same candidate rule as the "Objekte" list (NearbyList): objects with a
// position, not carried in an inventory, children of collapsed containers
// left out, other people's fresh presences included, own presence and stale
// ones left out, content filters applied. The radius is the only thing the
// list does not have — the list sorts by distance, the notification counts.
//
// Pure functions, no DOM: the text is what gets tested.

import { worldObjects } from './containers.js'
import { PRESENCE_TYPE, zeigeAnwesenheit } from './PresenceService.js'

export const NEARBY_RADIUS_M = 50
/** Positions the app starts with before the first real fix (GPSProvider). */
export const BOOT_SOURCES = new Set(['dummy', 'last'])

/** Metres between two WGS84 points — equirectangular, fine for 50 m. */
export function distM(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * 111320
  const dLon = (bLon - aLon) * 111320 * Math.cos(((aLat + bLat) / 2) * Math.PI / 180)
  return Math.hypot(dLat, dLon)
}

/**
 * Objects within `radiusM` of `pos`, nearest first.
 * @param {{objects: object[], pos: {lat:number, lon:number}, filters?: {matches?: (o: object) => boolean}|null,
 *          radiusM?: number, selfId?: string|((o: object) => boolean), now?: number}} p
 * @returns {{o: object, d: number}[]}
 */
export function nearbyObjects({ objects, pos, filters = null, radiusM = NEARBY_RADIUS_M, selfId = '', now = Date.now() }) {
  if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return []
  return worldObjects(objects || [])
    .filter(o => o && Number.isFinite(o.lat) && Number.isFinite(o.lon) && !o.carried_by)
    .filter(o => String(o.type || '').toLowerCase() !== PRESENCE_TYPE || zeigeAnwesenheit(o, selfId, now))
    .filter(o => !filters?.matches || filters.matches(o))
    .map(o => ({ o, d: distM(pos.lat, pos.lon, o.lat, o.lon) }))
    .filter(e => e.d <= radiusM)
    .sort((a, b) => a.d - b.d)
}

/** "2 Server verbunden" — null/undefined: the caller does not know, say nothing. */
export function serversText(connectedServers) {
  if (connectedServers == null) return ''
  const n = Number(connectedServers) || 0
  return n === 0 ? 'kein Server verbunden' : n === 1 ? '1 Server verbunden' : `${n} Server verbunden`
}

/**
 * The notification line. German: it is read by the person, not by code.
 * @param {{objects: object[], pos: object|null, filters?: object|null, radiusM?: number, selfId?: string, now?: number,
 *          connectedServers?: number|null}} p  connectedServers: servers with a live connection, appended when given
 */
export function nearbyStatusText({ objects, pos, filters = null, radiusM = NEARBY_RADIUS_M, selfId = '', now = Date.now(), connectedServers = null }) {
  const tail = serversText(connectedServers)
  const line = (s) => tail ? `${s} · ${tail}` : s
  if (!pos || !Number.isFinite(pos.lat) || BOOT_SOURCES.has(pos.source)) return line('Standort wird gesucht …')
  const list = nearbyObjects({ objects, pos, filters, radiusM, selfId, now })
  if (!list.length) return line(`Kein Objekt im Umkreis von ${radiusM} m`)
  const nearest = list[0]
  const name = String(nearest.o.name || nearest.o.id || 'Objekt').trim()
  const count = list.length === 1 ? '1 Objekt im Umkreis' : `${list.length} Objekte im Umkreis`
  return line(`Nächstes: ${name} (${Math.round(nearest.d)} m) · ${count}`)
}
