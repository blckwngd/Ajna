// styledMap — base map for Leaflet in Ajna's own look: streets, buildings and
// water drawn from vector tiles in the colours of the theme (theme.js).
//
// One data tile (at most zoom 14) serves many picture tiles. Its shapes become
// Path2D objects ONCE, in coordinates 0…1 across the tile; every picture tile
// only scales them. The same holds for the names: they are placed per data
// tile, so two neighbouring pictures agree on where a street name stands.

import { fetchTile, TILE_Z } from './vectorTiles.js'
import { roadStyle } from './scanMap.js'
import { mapColors } from './theme.js'
import { CANVAS_FONT } from './compassTape.js'

const SIZE = 512
const KEEP = 48               // data tiles held ready
const MINOR_FROM = 14         // picture zoom from which side streets are drawn
const STREET_NAMES_FROM = 16
const PLACE_PX = { city: 17, town: 15, village: 13, suburb: 13, quarter: 12, neighbourhood: 12, hamlet: 12 }

const shapes = new Map()      // "z/x/y" → Promise<{paths, streets, places}>

function shapesOf(tile) {
  const key = `${tile.z}/${tile.x}/${tile.y}`
  let hit = shapes.get(key)
  if (hit) shapes.delete(key)      // re-insert: the oldest is first
  else {
    hit = fetchTile(tile).then(layers => trace(layers, tile))
    // A failed tile must be asked for again the next time it is drawn.
    hit.catch(() => shapes.delete(key))
  }
  shapes.set(key, hit)
  if (shapes.size > KEEP) shapes.delete(shapes.keys().next().value)
  return hit
}

function trace(layers, { z, x: tx, y: ty }) {
  const n = 2 ** z, paths = {}, streets = new Map(), places = []
  const project = ([lon, lat]) => {
    const s = Math.sin(lat * Math.PI / 180)
    return [(lon + 180) / 360 * n - tx, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - ty]
  }
  const draw = (style, line, close) => {
    const p = (paths[style] ??= new Path2D())
    line.forEach(([px, py], i) => { if (i) p.lineTo(px, py); else p.moveTo(px, py) })
    if (close) p.closePath()
  }
  const each = (name, fn) => {
    for (const f of layers[name] || []) {
      const g = f.geometry, tags = f.properties || {}
      if (!g) continue
      if (g.type === 'Point') fn([project(g.coordinates)], tags, 'point')
      else if (g.type === 'LineString') fn(g.coordinates.map(project), tags, 'line')
      else if (g.type === 'MultiLineString') for (const l of g.coordinates) fn(l.map(project), tags, 'line')
      else if (g.type === 'Polygon') for (const r of g.coordinates) fn(r.map(project), tags, 'ring')
      else if (g.type === 'MultiPolygon') for (const p of g.coordinates) for (const r of p) fn(r.map(project), tags, 'ring')
    }
  }
  for (const name of ['park', 'water', 'building']) each(name, (l, _t, kind) => { if (kind === 'ring') draw(name, l, true) })
  each('waterway', (l) => draw('river', l, false))
  each('transportation', (l, tags, kind) => {
    const style = roadStyle(String(tags.class || ''), 0)
    if (style) draw(style, l, kind === 'ring')
  })
  // A street comes in many pieces; its name goes to the longest straight one.
  each('transportation_name', (l, tags) => {
    const name = tags['name:de'] || tags.name
    if (!name) return
    for (let i = 1; i < l.length; i++) {
      const [ax, ay] = l[i - 1], [bx, by] = l[i], len = Math.hypot(bx - ax, by - ay)
      if (len <= (streets.get(name)?.len || 0)) continue
      let angle = Math.atan2(by - ay, bx - ax)
      if (Math.abs(angle) > Math.PI / 2) angle += angle > 0 ? -Math.PI : Math.PI   // never upside down
      streets.set(name, { name, len, x: (ax + bx) / 2, y: (ay + by) / 2, angle })
    }
  })
  each('place', ([[px, py]], tags) => {
    const size = PLACE_PX[tags.class]
    const name = tags['name:de'] || tags.name
    if (size && name) places.push({ name, x: px, y: py, angle: 0, size, rank: Number(tags.rank) || 99 })
  })
  places.sort((a, b) => b.size - a.size || a.rank - b.rank)
  return { paths, places, streets: [...streets.values()].sort((a, b) => b.len - a.len), placed: new Map() }
}

/** Names that fit at this scale without touching each other or the tile edge. */
function labelsFor(data, zoom, px, ctx) {
  const hit = data.placed.get(zoom)
  if (hit) return hit
  const out = [], boxes = []
  const names = [...(zoom >= 11 && zoom < 17 ? data.places : []), ...(zoom >= STREET_NAMES_FROM ? data.streets : [])]
  for (const l of names) {
    const size = l.size || 12
    ctx.font = `500 ${size}px ${CANVAS_FONT}`
    const w = ctx.measureText(l.name).width
    if (l.len && l.len * px < w * 0.7) continue
    const c = Math.abs(Math.cos(l.angle)), s = Math.abs(Math.sin(l.angle))
    const hw = (w * c + size * s) / 2 + 6, hh = (w * s + size * c) / 2 + 6
    const x = l.x * px, y = l.y * px
    if (x < hw || y < hh || x > px - hw || y > px - hh) continue
    if (boxes.some(b => Math.abs(b.x - x) < b.hw + hw && Math.abs(b.y - y) < b.hh + hh)) continue
    boxes.push({ x, y, hw, hh })
    out.push({ ...l, x, y, size })
  }
  data.placed.set(zoom, out)
  return out
}

function paint(ctx, data, { zoom, px, ox, oy, dpr }) {
  const c = mapColors(), { paths } = data
  const base = () => ctx.setTransform(dpr, 0, 0, dpr, -ox * dpr, -oy * dpr)
  base()
  ctx.scale(px, px)
  const fill = (name, color) => { if (paths[name]) { ctx.fillStyle = color; ctx.fill(paths[name], 'evenodd') } }
  const line = (name, color, width, dash = []) => {
    if (!paths[name]) return
    ctx.strokeStyle = color; ctx.lineWidth = width / px; ctx.setLineDash(dash.map(d => d / px)); ctx.stroke(paths[name])
  }
  const grow = Math.max(1, 2 ** ((zoom - 16) * 0.8))
  ctx.lineJoin = ctx.lineCap = 'round'
  fill('park', c.park)
  fill('water', c.water)
  line('river', c.water, zoom >= 14 ? 3 * grow : 1.5)
  if (zoom >= 14) { fill('building', c.building); line('building', c.outline, 0.7) }
  if (zoom >= MINOR_FROM) line('minor', c.minor, 1.1 * grow)
  line('main', c.main, zoom >= 14 ? 2 * grow : 1.2)
  ctx.lineCap = 'butt'
  line('rail', c.minor, 0.9, [4, 3])
  ctx.setLineDash([])
  base()
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  for (const l of labelsFor(data, zoom, px, ctx)) {
    ctx.save()
    ctx.translate(l.x, l.y)
    ctx.rotate(l.angle)
    ctx.font = `500 ${l.size}px ${CANVAS_FONT}`
    ctx.lineWidth = 3.5; ctx.strokeStyle = c.ground; ctx.strokeText(l.name, 0, 0)
    ctx.fillStyle = c.text; ctx.fillText(l.name, 0, 0)
    ctx.restore()
  }
}

/** @param {object} L Leaflet  @returns {object} layer; `redraw()` after a change of theme */
export function createStyledLayer(L) {
  const Layer = L.GridLayer.extend({
    createTile({ x, y, z }, done) {
      const canvas = document.createElement('canvas')
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = canvas.height = SIZE * dpr
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = mapColors().ground
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      // 512 px tiles: this picture is tile x/y of zoom z − 1.
      const up = Math.max(0, z - 1 - TILE_Z), f = 2 ** up
      const tile = { z: z - 1 - up, x: Math.floor(x / f), y: Math.floor(y / f) }
      shapesOf(tile).then(data => {
        paint(ctx, data, { zoom: z, px: SIZE * f, ox: (x - tile.x * f) * SIZE, oy: (y - tile.y * f) * SIZE, dpr })
        done(null, canvas)
      }, err => done(err, canvas))
      return canvas
    },
  })
  return new Layer({ tileSize: SIZE, minZoom: 2, maxZoom: 22, noWrap: true, updateWhenZooming: false,
    attribution: '&copy; OpenStreetMap contributors, OpenMapTiles' })
}
