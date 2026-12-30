// scanModes — the presets of the scanner: one tap narrows the world to one
// theme ("Live", "Spiel", "Info" …).
//
// A mode is NOT a second content filter. It lies on top of the player's own
// selection (AgentFilters) and only ever narrows it; switching back to "all"
// restores exactly what was there. It lives in memory only: after a restart a
// forgotten mode would look like a half-empty world.
//
// WHERE AN OBJECT BELONGS is said by its agent: a layer in the manifest may
// carry `mode`. A layer with a predicate decides for the objects it matches,
// the "all" layer for the rest. The tables below only cover agents that do
// not say it yet, and objects without an agent.

import { PRESENCE_TYPE } from './PresenceService.js'

export const ALL = 'all'

/** `dark`/`light` = accent colour per scanner theme, `icon` = path on a 24×24 grid. */
export const SCAN_MODES = [
  { key: ALL,      label: 'Alles',    dark: '#9fb0c3', light: '#52606d',
    icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
  { key: 'live',   label: 'Live',     dark: '#e9a94b', light: '#8f5800',
    icon: 'M3 12h4l3-8 4 16 3-8h4' },
  { key: 'game',   label: 'Spiel',    dark: '#b79be8', light: '#6a48b0',
    icon: 'M12 3l9 9-9 9-9-9z' },
  { key: 'info',   label: 'Info',     dark: '#6db7d8', light: '#17698f',
    icon: 'M12 11v6M12 7.2v.3M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z' },
  { key: 'tech',   label: 'Technik',  dark: '#7cc4a0', light: '#1f7a55',
    icon: 'M5 9a10 10 0 0 1 14 0M8 13a6 6 0 0 1 8 0M12 18v.5' },
  { key: 'people', label: 'Menschen', dark: '#e08c7d', light: '#a8412f',
    icon: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0' },
]

const BY_KEY = new Map(SCAN_MODES.map(m => [m.key, m]))
export const isScanMode = (key) => BY_KEY.has(key)
export const scanMode = (key) => BY_KEY.get(key) || BY_KEY.get(ALL)

const MODE_BY_SOURCE = {
  opensky: 'live', aisstream: 'live', vesselfinder: 'live', aprs: 'live', cits: 'live', movebank: 'live',
  overpass: 'info', wikipedia: 'info', denkmal: 'info', kartevonmorgen: 'info',
  wigle: 'tech', robot: 'tech',
  'world-director': 'game',
}

const MODE_BY_TYPE = {
  aircraft: 'live', plane: 'live', ship: 'live', vessel: 'live', boat: 'live',
  npc: 'game', enemy: 'game', dragon: 'game', animal: 'game', item: 'game',
  hint: 'game', diamond: 'game', chest: 'game', call: 'game',
  poi: 'info',
  wifi: 'tech', mast: 'tech', uwb_anchor: 'tech', uwb_network: 'tech',
}

/** Theme of the objects behind one switch of the content filter, null = unknown. */
export function modeOfLayer(source, layers, layer) {
  const said = (l) => isScanMode(l?.mode) && l.mode !== ALL ? l.mode : null
  const p = layer?.predicate
  return said(layer) || said((layers || []).find(l => !l.predicate && said(l))) || MODE_BY_SOURCE[source]
    || (p?.field === 'type' ? MODE_BY_TYPE[String(p.equals).toLowerCase()] : null) || null
}

/** What the agent says: a matching specific layer first, then its general one. */
function modeFromLayers(record, layers, matches) {
  let general = null
  for (const l of layers || []) {
    if (!isScanMode(l?.mode) || l.mode === ALL) continue
    if (!l.predicate) general ??= l.mode
    else if (matches(record, l.predicate)) return l.mode
  }
  return general
}

/**
 * Theme of an object — or null when nothing is known about it. Such objects
 * show up under "Alles" only; guessing would put them where nobody looks.
 *
 * @param {object} record
 * @param {object[]} [layers]   layers of the manifest of `state.source`
 * @param {(record:object, predicate:object) => boolean} [matches]
 */
export function modeOf(record, layers = null, matches = () => false) {
  const type = String(record?.type || '').toLowerCase()
  if (type === PRESENCE_TYPE) return 'people'
  if (record?.state?.ha_bridge) return 'tech'
  return modeFromLayers(record, layers, matches)
    || MODE_BY_SOURCE[record?.state?.source]
    || MODE_BY_TYPE[type]
    || null
}
