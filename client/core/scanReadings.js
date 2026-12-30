// scanReadings — what the scanner says about a target: at most four measured
// values, each with its unit. Only values the object really carries; a missing
// one is left out, never shown as zero.

import { t, sprache } from './i18n.js'

const WINDS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
const MAX_READINGS = 4

/** null, '' and undefined are "not measured" — Number(null) would be 0. */
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v)
const fmt = (v, digits = 0) => v.toLocaleString(sprache() || 'de', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** Compass bearing from a to b in degrees, 0 = north, clockwise. */
export function bearingDeg(a, b) {
  const east = (b.lon - a.lon) * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180)
  return (Math.atan2(east, b.lat - a.lat) * 180 / Math.PI + 360) % 360
}

export const windName = (deg) => t(WINDS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16])

/** @returns {{value:string, unit:string}} */
export function splitDistance(m) {
  if (!Number.isFinite(m)) return { value: '–', unit: '' }
  return m < 1000 ? { value: fmt(Math.round(m)), unit: 'm' } : { value: fmt(m / 1000, m < 10000 ? 2 : 1), unit: 'km' }
}
export const distanceText = (m) => { const d = splitDistance(m); return `${d.value} ${d.unit}`.trim() }

/** A set range: whole numbers, no invented precision. */
export const rangeText = (m) => m < 1000 ? `${fmt(m)} m` : `${(m / 1000).toLocaleString(sprache() || 'de', { maximumFractionDigits: 1 })} km`

/** Speed in km/h from whatever field the agent uses. */
function speedKmh(s) {
  const kmh = num(s.speed_kmh)
  if (kmh !== null) return kmh
  const mps = num(s.adsb?.v) ?? num(s.speed_mps)
  return mps === null ? null : mps * 3.6
}
const courseDeg = (s) => num(s.adsb?.trk) ?? num(s.course) ?? num(s.course_deg) ?? num(s.heading_deg)

/** Course of a moving object — the scope draws those as arrows. */
export function courseOf(o) {
  const s = o?.state || {}
  if (s.moving === false || s.on_ground === true) return null
  return courseDeg(s)
}

/**
 * @param {object} o  record
 * @param {{distanceM:number, bearing:number}} rel
 * @returns {Array<{label:string, value:string, unit:string}>}
 */
export function readingsFor(o, { distanceM, bearing }) {
  const s = o?.state || {}
  const out = Number.isFinite(distanceM) ? [{ label: t('Entfernung'), ...splitDistance(distanceM) }] : []
  if (Number.isFinite(bearing)) {
    out.push({ label: t('Peilung'), value: fmt(Math.round(bearing) % 360), unit: `° ${windName(bearing)}` })
  }
  const add = (label, value, unit, digits = 0) => { if (value !== null) out.push({ label: t(label), value: fmt(value, digits), unit }) }

  const type = String(o?.type || '').toLowerCase()
  add('Temperatur', num(s.weather?.temp_c), '°C', 1)
  add('Luftfeuchte', num(s.weather?.humidity), '%')
  if (type === 'aircraft') add('Höhe', num(o.altitude), 'm')
  const speed = speedKmh(s)
  if (speed !== null && s.moving !== false) add('Tempo', speed, 'km/h', speed < 100 ? 1 : 0)
  const course = courseOf(o)
  if (course !== null) out.push({ label: t('Kurs'), value: fmt(Math.round(course) % 360), unit: `° ${windName(course)}` })
  if (type === 'enemy' || type === 'npc') add('Leben', num(s.hp?.current), '')
  return out.slice(0, MAX_READINGS)
}

/** Age of the data as text; '' when it is unknown. */
export function ageText(iso, now = Date.now()) {
  const ms = now - Date.parse(String(iso || '').replace(' ', 'T'))
  if (!Number.isFinite(ms)) return ''
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return t('vor {n} s', { n: s })
  if (s < 3600) return t('vor {n} min', { n: Math.round(s / 60) })
  if (s < 86400) return t('vor {n} Std.', { n: Math.round(s / 3600) })
  return t('vor {n} Tagen', { n: Math.round(s / 86400) })
}
