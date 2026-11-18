// tagTexture — draw an ArUco tag into a canvas, for placeholders in the 3D
// view (the virtual tag coincides with the printed one) and for previews.
// Same layout as the dictionary's generateSVG: one cell of white quiet zone,
// the black square, and the code bits inside it.

import { AR } from './vendor/js-aruco2/index.js'

const dictCache = new Map()
function dictionary(name) {
  let d = dictCache.get(name)
  if (!d) { d = new AR.Dictionary(name); dictCache.set(name, d) }
  return d
}

/** Cells per edge including the quiet zone, and the bit matrix of a tag (true = white). */
export function tagCells(dictName, id) {
  const d = dictionary(dictName)
  const code = d.codeList[id]
  if (code == null) return null
  const size = d.markSize - 2               // bits per edge
  const units = d.markSize + 2              // cells per edge including quiet zone
  // numeric codes in the dictionary → binary string, left-padded
  const bits = (typeof code === 'string' ? code : code.toString(2)).padStart(size * size, '0')
  const white = []
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (bits[y * size + x] === '1') white.push([x + 2, y + 2])
  return { units, markSize: d.markSize, white }
}

/**
 * Draw the tag into a 2D context, `px` pixels per edge (whole tag incl. quiet zone).
 * @returns {boolean} false when the id is not in the dictionary
 */
export function drawTag(ctx, dictName, id, px) {
  const t = tagCells(dictName, id)
  if (!t) return false
  const cell = px / t.units
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, px, px)
  ctx.fillStyle = '#000'; ctx.fillRect(cell, cell, cell * t.markSize, cell * t.markSize)
  ctx.fillStyle = '#fff'
  for (const [x, y] of t.white) ctx.fillRect(Math.round(x * cell), Math.round(y * cell), Math.ceil(cell), Math.ceil(cell))
  return true
}

/** Edge of the whole tag (with quiet zone) for a given black-square edge. */
export function tagOuterSize(dictName, sizeM) {
  const d = dictionary(dictName)
  return sizeM * (d.markSize + 2) / d.markSize
}
