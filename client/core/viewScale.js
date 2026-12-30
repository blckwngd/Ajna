// viewScale — one scale for the map and the scanner. Whoever is zoomed in on
// one view finds the other one just as close, and a change of mode leaves the
// scale alone.
//
// Stored is a Leaflet zoom level (fractions allowed). The pages are separate
// bundles, so localStorage carries it; a view reads it when it is shown.

const KEY = 'ajna.view.zoom'
const WORLD_M = 40075016.686
const TILE_PX = 256

export const MAP_MAX_ZOOM = 24

/** @returns {number|null} the zoom level last chosen, null before the first choice */
export function savedZoom() {
  try {
    const raw = localStorage.getItem(KEY)
    const z = raw === null ? NaN : Number(raw)
    return Number.isFinite(z) ? z : null
  } catch { return null }
}

export function saveZoom(zoom) {
  if (!Number.isFinite(zoom)) return
  try { localStorage.setItem(KEY, String(Math.round(zoom * 1000) / 1000)) } catch {}
}

const worldAt = (lat) => WORLD_M * Math.cos(lat * Math.PI / 180) / TILE_PX

/** Metres covered by `px` pixels at this zoom level. */
export const metresFor = (zoom, lat, px) => worldAt(lat) / 2 ** zoom * px

/** Zoom level at which `px` pixels cover this many metres. */
export const zoomForMetres = (metres, lat, px) => Math.log2(worldAt(lat) * px / metres)
