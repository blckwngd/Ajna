// aruco.worker.js — ArUco detection off the main thread.
//
// Two ways to feed it:
//   • 'stream': the main thread transfers the readable side of a
//     MediaStreamTrackProcessor (camera track or canvas.captureStream()). The
//     worker pulls VideoFrames itself, scales them to the pixel budget, reads
//     RGBA from an OffscreenCanvas and detects. The main thread never touches
//     a pixel — that is what removes the 140 ms hitch measured in the app.
//   • 'detect': the main thread grabbed an RGBA buffer (fallback for browsers
//     without MediaStreamTrackProcessor) and transfers it here for detection.
//
// Results carry the markers (px of the processing image, y down), the sizes
// and the costs; geometry and snapping stay on the main thread (ArucoTracking).

import { AR } from './vendor/js-aruco2/index.js'

const cfg = { dict: 'ARUCO_MIP_36h12', maxHamming: 4, longEdge: 640, maxHz: 15 }
const detectors = new Map()
let canvas = null, ctx = null
let reader = null, loopGen = 0
let lastAt = 0

function detector(dict) {
  const key = `${dict}|${cfg.maxHamming}`
  let d = detectors.get(key)
  if (!d) {
    if (detectors.size > 8) detectors.clear()
    d = new AR.Detector({ dictionaryName: dict, maxHammingDistance: cfg.maxHamming })
    detectors.set(key, d)
  }
  return d
}

function run(img, dicts) {
  const out = []
  for (const dict of dicts) {
    for (const m of detector(dict).detect(img)) out.push({ dict, id: m.id, corners: m.corners, hamming: m.hammingDistance })
  }
  return out
}

function ensureCanvas(w, h) {
  if (!canvas) { canvas = new OffscreenCanvas(w, h); ctx = canvas.getContext('2d', { willReadFrequently: true }) }
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
}

async function loop(gen, dicts) {
  while (reader && gen === loopGen) {
    let frame
    try {
      const r = await reader.read()
      if (r.done) break
      frame = r.value
    } catch { break }
    if (gen !== loopGen) { frame.close(); break }
    const now = performance.now()
    if (now - lastAt < 1000 / cfg.maxHz) { frame.close(); continue }   // pace: battery, not budget
    lastAt = now
    try {
      const srcW = frame.displayWidth || frame.codedWidth, srcH = frame.displayHeight || frame.codedHeight
      const scale = cfg.longEdge / Math.max(srcW, srcH)
      const w = Math.max(1, Math.round(srcW * scale)), h = Math.max(1, Math.round(srcH * scale))
      const t0 = performance.now()
      const bmp = await createImageBitmap(frame, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
      frame.close(); frame = null
      ensureCanvas(w, h)
      ctx.drawImage(bmp, 0, 0)
      bmp.close()
      const img = ctx.getImageData(0, 0, w, h)
      const t1 = performance.now()
      const markers = run(img, dicts)
      const t2 = performance.now()
      self.postMessage({ type: 'result', markers, width: w, height: h, srcW, srcH, grabMs: t1 - t0, detMs: t2 - t1 })
    } catch (e) {
      try { frame && frame.close() } catch {}
      self.postMessage({ type: 'error', message: String(e && e.message || e) })
    }
  }
}

self.onmessage = (e) => {
  const m = e.data || {}
  if (m.type === 'config') {
    Object.assign(cfg, m.cfg || {})
    if (m.cfg && 'maxHamming' in m.cfg) detectors.clear()
  } else if (m.type === 'stream') {
    // new source: drop the old reader, start pulling from the new stream
    loopGen++
    try { reader && reader.cancel() } catch {}
    reader = m.readable.getReader()
    loop(loopGen, m.dicts || [cfg.dict])
  } else if (m.type === 'dicts') {
    // restart the loop with another dictionary set on the same reader
    if (reader) { loopGen++; loop(loopGen, m.dicts || [cfg.dict]) }
  } else if (m.type === 'detect') {
    const t0 = performance.now()
    const img = { width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) }
    const markers = run(img, m.dicts || [cfg.dict])
    self.postMessage({ type: 'result', seq: m.seq, markers, width: m.width, height: m.height, srcW: m.srcW, srcH: m.srcH,
      kind: m.kind, grabMs: m.grabMs, detMs: performance.now() - t0 })
  } else if (m.type === 'stop') {
    loopGen++
    try { reader && reader.cancel() } catch {}
    reader = null
  }
}
