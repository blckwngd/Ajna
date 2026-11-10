// MarkerSheet — geometry of the printed tag sheet used as calibration board.
// Mirrors client/poc/marker/sheet.js (the print page draws exactly this grid).
//
// Board coordinates are millimetres, origin at the top-left of the first tag's
// quiet zone, x right, y DOWN like the printed page. Each tag's `corners` are
// the four corners of its BLACK square in detector order: TL, TR, BR, BL.

export function parseIds(spec, max = 250) {
  const ids = []
  for (const part of String(spec || '0').split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/)
    if (!m) continue
    const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a
    for (let i = a; i <= b && i < max; i++) ids.push(i)
  }
  return ids
}

/**
 * @param {{ids:number[], mm:number, cols?:number, gapMm?:number, labelMm?:number, markSize?:number}} o
 *   mm       edge of the black square
 *   cols     tags per row
 *   gapMm    white gap between cells
 *   labelMm  caption strip below each tag (part of the cell)
 *   markSize cells per edge of the dictionary (8 for ARUCO_MIP_36h12)
 */
export function sheetLayout({ ids, mm, cols = 3, gapMm = 10, labelMm = 5, markSize = 8 }) {
  const totalMm = mm * (markSize + 2) / markSize
  const q = mm / markSize
  const colPitch = totalMm + gapMm
  const rowPitch = totalMm + labelMm + gapMm
  const tags = ids.map((id, i) => {
    const col = i % cols, row = Math.floor(i / cols)
    const x = col * colPitch + q, y = row * rowPitch + q
    return { id, col, row, corners: [{ x, y }, { x: x + mm, y }, { x: x + mm, y: y + mm }, { x, y: y + mm }] }
  })
  const rows = Math.ceil(ids.length / cols)
  return {
    mm, totalMm, q, cols, rows, gapMm, labelMm, colPitch, rowPitch,
    widthMm: cols * colPitch - gapMm, heightMm: rows * rowPitch - gapMm,
    tags, byId: new Map(tags.map(t => [t.id, t])),
  }
}

/** The default calibration sheet: print.html?ids=0-11&mm=30 */
export const DEFAULT_SHEET = Object.freeze({ ids: '0-11', mm: 30, cols: 3, gapMm: 10 })
