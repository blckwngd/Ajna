// scanMap — the stylised map under the scanner: streets, buildings and water
// as plain shapes, no tiles with somebody else's colours and labels.
//
// The geometry comes from the same vector tiles as the 3D scenery
// (vectorTiles.js). It is turned ONCE into Path2D objects in metres around an
// anchor; every frame then only rotates and scales those. That is what makes a
// map that turns with the player cheap enough for the battery.

import { sceneryNear, TILE_Z } from './vectorTiles.js'
import { wgs84ToEnu } from './geoMath.js'

/** Steps of the + and − buttons; pinching takes any value in between. */
export const RANGES_M = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000]
/** Loaded beyond the outer ring: the corners of the scope, plus some walking. */
const MARGIN = 2
const MIN_Z = 8
/** Above these ranges the detail would only be noise. */
const BUILDINGS_MAX_M = 1000
const MINOR_ROADS_MAX_M = 1000

const MAIN_ROAD = /^(motorway|trunk|primary|secondary|tertiary)/
const NO_ROAD = /^(ferry|aerialway)/

export const DEFAULT_RANGE_M = 500

/** Next step from any range; step 0 is the smallest one that covers it. */
export const nextRange = (rangeM, step) => {
  const last = RANGES_M.length - 1
  let i = RANGES_M.findIndex(r => r >= rangeM * 0.99)
  if (i < 0) i = last
  // Between two steps, going up already means the one that covers it.
  if (step > 0 && RANGES_M[i] > rangeM * 1.01) step--
  return RANGES_M[Math.max(0, Math.min(last, i + step))]
}

export const clampRange = (rangeM) => Math.max(RANGES_M[0], Math.min(RANGES_M.at(-1), rangeM))

/** Tile zoom so that the scope needs a handful of tiles, whatever the range. */
export function zoomFor(lat, rangeM) {
  const world = 40075016 * Math.cos(lat * Math.PI / 180)
  return Math.max(MIN_Z, Math.min(TILE_Z, Math.floor(Math.log2(world / (rangeM * MARGIN)))))
}

/** Which style a road gets — or null when it is not drawn at this range. */
export function roadStyle(cls, rangeM) {
  if (NO_ROAD.test(cls)) return null
  if (cls === 'rail') return 'rail'
  if (MAIN_ROAD.test(cls)) return 'main'
  return rangeM <= MINOR_ROADS_MAX_M ? 'minor' : null
}

/**
 * @returns {Promise<{anchor:{lat:number,lon:number}, rangeM:number, paths:Record<string, Path2D>}>}
 */
export async function loadScanMap(lat, lon, rangeM) {
  const anchor = { lat, lon }
  const layers = ['water', 'waterway', 'park', 'transportation']
  if (rangeM <= BUILDINGS_MAX_M) layers.push('building')
  const data = await sceneryNear(lat, lon, rangeM * MARGIN, layers, zoomFor(lat, rangeM))

  const paths = {}
  const trace = (style, line, close) => {
    const p = (paths[style] ??= new Path2D())
    line.forEach(([la, lo], i) => {
      const { E, N } = wgs84ToEnu(anchor, la, lo, 0)
      if (i) p.lineTo(E, -N); else p.moveTo(E, -N)
    })
    if (close) p.closePath()
  }
  for (const f of data.transportation) {
    const style = roadStyle(String(f.tags.class || ''), rangeM)
    if (style) trace(style, f.coordinates, !!f.rings)
  }
  for (const f of data.waterway) trace('river', f.coordinates, false)
  for (const name of ['water', 'park', 'building']) {
    for (const f of data[name] || []) for (const ring of f.rings || []) trace(name, ring, true)
  }
  return { anchor, rangeM, paths }
}
