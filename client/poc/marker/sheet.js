// Layout of the printed tag sheet — shared by print.html (draws it) and
// aruco.html (uses it as calibration board). Plain script, global AjnaSheet.
//
// Board coordinates are millimetres, origin at the top-left of the first tag's
// quiet zone, x to the right, y DOWN (like the printed page). Each tag's
// `corners` are the four corners of its BLACK square in the order the
// detector reports them for the canonical orientation: TL, TR, BR, BL.
;(function (root) {
  function parseIds(spec, max) {
    const ids = []
    for (const part of String(spec || '0').split(',')) {
      const m = part.trim().match(/^(\d+)(?:-(\d+))?$/)
      if (!m) continue
      const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a
      for (let i = a; i <= b && i < max; i++) ids.push(i)
    }
    return ids
  }

  // mm      edge of the black square
  // cols    tags per row
  // gapMm   white gap between cells (horizontal and vertical)
  // labelMm height of the caption strip below each tag (part of the cell)
  // markSize cells per edge of the dictionary (8 for ARUCO_MIP_36h12, 7 for ARUCO)
  function layout({ ids, mm, cols = 3, gapMm = 10, labelMm = 5, markSize = 8 }) {
    const totalMm = mm * (markSize + 2) / markSize   // black square + 1 cell quiet zone each side
    const q = mm / markSize                           // quiet zone width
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

  root.AjnaSheet = { parseIds, layout }
})(typeof globalThis !== 'undefined' ? globalThis : this)
