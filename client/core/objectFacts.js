// objectFacts — what the object card prints: only facts the record really
// carries. Agents fill `state` as they like, so every value is checked here and
// goes on screen as text, never as markup.

import { t } from './i18n.js'
import { inSprache } from './Sprachwahl.js'
import { readingsFor } from './scanReadings.js'
import { describeRequires, interactionReply } from './InteractionReply.js'
import { textureOf } from './Appearance.js'

const MAX_FACTS = 8
const MAX_CHARS = 70
const CALL_STATUS = { open: 'offen', claimed: 'angenommen', pending: 'wird geprüft', done: 'erledigt', cancelled: 'abgebrochen' }

const text = (v) => {
  const s = typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString() : typeof v === 'string' ? v.trim() : ''
  return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS - 1) + '…' : s
}

/** Life of a figure, or null. @returns {{current:number, max:number}|null} */
export function lifeOf(o) {
  const current = Number(o?.state?.hp?.current), max = Number(o?.state?.hp?.max)
  return o?.state?.hp && Number.isFinite(current) && max > 0 ? { current: Math.max(0, Math.min(max, current)), max } : null
}

/** Picture of the object: its texture or the image its source names. https only. */
export function imageOf(o) {
  const own = textureOf(o)
  if (own) return own
  for (const v of [o?.state?.image, o?.state?.photo]) if (typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(v)) return v
  return null
}

/** Who took the picture, where the source names it. @returns {{by:string, link:string}|null} */
export function photoCreditOf(o) {
  const { photo, photo_by: by, photo_link: link } = o?.state || {}
  if (!photo || typeof link !== 'string' || !/^https:\/\/[^\s"'<>]+$/i.test(link)) return null
  return { by: text(by), link }
}

/** The text of the card; `optional` drops the "nothing special" filler. A quest tells its task. */
export function storyOf(o, optional = false) {
  if (String(o?.type || '').toLowerCase() === 'call') return inSprache(o.state?.call?.task) || t('Auftrag ohne Beschreibung')
  const story = String(interactionReply(o, 'examine', o?.name) || '').trim()
  return optional && story === interactionReply({ name: o?.name }, 'examine', o?.name) ? '' : story
}

/**
 * @param {object} o  record
 * @param {{distanceM?:number, bearing?:number}} [rel]
 * @returns {Array<{label:string, value:string}>}
 */
export function factsOf(o, rel = {}) {
  const s = o?.state || {}, tags = s.osm_tags || {}, type = String(o?.type || '').toLowerCase()
  const out = readingsFor(o, rel).filter(r => !(lifeOf(o) && r.label === t('Leben')))
    .map(r => ({ label: r.label, value: /^[°%]/.test(r.unit) ? `${r.value}${r.unit}` : `${r.value} ${r.unit}`.trim() }))
  const add = (label, value, unit = '') => {
    const v = text(value)
    if (v) out.push({ label: t(label), value: unit ? `${v} ${unit}` : v })
  }
  if (type === 'call') {
    const c = s.call || {}
    add('Status', t(CALL_STATUS[c.status] || 'offen'))
    add('Gefordert', describeRequires(c).join(', '))
    if (Array.isArray(c.rewardItems) && c.rewardItems.length) add('Belohnung', t('{n} Gegenstände', { n: c.rewardItems.length }))
  }
  add('Rufzeichen', s.callsign || s.adsb?.callsign)
  add('Kennzeichen', s.registration || s.adsb?.registration)
  add('Ziel', s.destination)
  add('Flagge', s.country || s.flag)
  add('Länge', s.length_m, 'm')
  add('Verschlüsselung', s.encryption)
  add('Kanal', s.channel)
  add('Akku', s.battery, '%')
  add('Zustand', s.ha_state)
  add('Geöffnet', tags.opening_hours)
  add('Küche', tags.cuisine)
  add('Adresse', [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' '))
  add('Ort', s.monument_place)
  add('Denkmalnummer', s.monument_ref)
  if (s.portable === true && !o.carried_by) add('Tragbar', t('ja'))
  return out.slice(0, MAX_FACTS)
}
