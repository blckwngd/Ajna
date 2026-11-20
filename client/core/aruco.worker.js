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
// Search and follow: a full frame is searched at most once per second (or when
// nothing was found); in between only a window around the last detections is
// cut out of the frame — at native resolution, which costs a tenth of the
// pixels and sees small tags farther away (docs/marker.md, "Verfolgen im
// Ausschnitt"). Corners are always reported in the coordinates of the full
// processing frame (long edge = cfg.longEdge), so the main thread does not
// care which path produced them; `pxScale` says how many processed pixels one
// reported pixel had (for the minimum-size check).

import { AR, CV } from './vendor/js-aruco2/index.js'

const cfg = { dict: 'ARUCO_MIP_36h12', maxHamming: 4, longEdge: 640, maxHz: 15, fullEveryMs: 1000, roiLong: 320, roiMargin: 1.0, roiMaxFraction: 0.4 }
const detectors = new Map()
let canvas = null, ctx = null
let reader = null, loopGen = 0
let lastAt = 0
let roi = null, lastFull = 0   // follow window in source pixels (stream path)
let roiMisses = 0              // consecutive empty searches INSIDE the window
let groi = null, glastFull = 0, groiMisses = 0   // same for the gray 'detect' path (engine pixel array)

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

// Same pipeline as AR.Detector.detect, minus the RGBA→gray step: the engine's
// CameraPixelArray already delivers luminance.
function detectGray(det, gray, w, h) {
  det.grey.width = w; det.grey.height = h; det.grey.data = gray
  CV.adaptiveThreshold(det.grey, det.thres, 2, 7)
  det.contours = CV.findContours(det.thres, det.binary)
  det.candidates = det.findCandidates(det.contours, w * 0.01, 0.05, 10)
  det.candidates = det.clockwiseCorners(det.candidates)
  det.candidates = det.notTooNear(det.candidates, 10)
  return det.findMarkers(det.grey, det.candidates, 49)
}
function runGray(gray, w, h, dicts) {
  const out = []
  for (const dict of dicts) {
    for (const m of detectGray(detector(dict), gray, w, h)) out.push({ dict, id: m.id, corners: m.corners, hamming: m.hammingDistance })
  }
  return out
}

function ensureCanvas(w, h) {
  if (!canvas) { canvas = new OffscreenCanvas(w, h); ctx = canvas.getContext('2d', { willReadFrequently: true }) }
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
}

// Follow window from the markers of this frame (source pixels), expanded by the margin.
function nextRoi(markers, srcW, srcH) {
  if (!markers.length) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const m of markers) for (const c of m.src) { x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y); x1 = Math.max(x1, c.x); y1 = Math.max(y1, c.y) }
  const w = x1 - x0, h = y1 - y0, mx = Math.max(w, h) * cfg.roiMargin
  const rx = Math.max(0, Math.floor(x0 - mx)), ry = Math.max(0, Math.floor(y0 - mx))
  const rw = Math.min(srcW - rx, Math.ceil(x1 + mx) - rx), rh = Math.min(srcH - ry, Math.ceil(y1 + mx) - ry)
  if (rw < 16 || rh < 16) return null
  return { x: rx, y: ry, w: rw, h: rh }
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
    const atEpoch = performance.timeOrigin + now   // Aufnahmezeit (Uhr des Hauptthreads ≠ Worker-Uhr → Epoche)
    try {
      const srcW = frame.displayWidth || frame.codedWidth, srcH = frame.displayHeight || frame.codedHeight
      const scale = cfg.longEdge / Math.max(srcW, srcH)
      const w = Math.max(1, Math.round(srcW * scale)), h = Math.max(1, Math.round(srcH * scale))
      const useRoi = !!roi && (now - lastFull < cfg.fullEveryMs) && roi.w * roi.h <= cfg.roiMaxFraction * srcW * srcH
      const t0 = performance.now()
      let bmp, rs, ox = 0, oy = 0, pw = w, ph = h
      if (useRoi) {
        rs = Math.min(1, cfg.roiLong / Math.max(roi.w, roi.h))
        pw = Math.max(1, Math.round(roi.w * rs)); ph = Math.max(1, Math.round(roi.h * rs))
        try {
          bmp = await createImageBitmap(frame, roi.x, roi.y, roi.w, roi.h, { resizeWidth: pw, resizeHeight: ph, resizeQuality: 'low' })
          ox = roi.x; oy = roi.y
        } catch { bmp = null }
      }
      if (!bmp) {
        rs = scale; pw = w; ph = h; ox = 0; oy = 0
        bmp = await createImageBitmap(frame, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
        lastFull = now
      }
      frame.close(); frame = null
      ensureCanvas(pw, ph)
      ctx.drawImage(bmp, 0, 0)
      bmp.close()
      const img = ctx.getImageData(0, 0, pw, ph)
      const t1 = performance.now()
      const found = run(img, dicts)
      const t2 = performance.now()
      // back to source pixels (for the next window) and to full-frame processing pixels (for the main thread)
      for (const m of found) {
        m.src = m.corners.map(c => ({ x: ox + c.x / rs, y: oy + c.y / rs }))
        m.corners = m.src.map(c => ({ x: c.x * scale, y: c.y * scale }))
      }
      // The window outlives a failed full-frame search: a small tag far away
      // is invisible in the 640-px full frame but still readable in the native
      // window (measured: the periodic search cut the range to 0.72 m). Only
      // three empty searches inside the window drop it.
      if (found.length) { roi = nextRoi(found, srcW, srcH); roiMisses = 0 }
      else if (useRoi && ox === roi?.x) { if (++roiMisses >= 3) { roi = null; roiMisses = 0 } }
      else if (!roi) { roiMisses = 0 }
      const markers = found.map(m => ({ dict: m.dict, id: m.id, corners: m.corners, hamming: m.hamming }))
      self.postMessage({ type: 'result', markers, width: w, height: h, srcW, srcH, roi: ox !== 0 || oy !== 0 || pw !== w, pxScale: rs / scale,
        grabMs: t1 - t0, detMs: t2 - t1, procPx: pw * ph, atEpoch })
    } catch (e) {
      try { frame && frame.close() } catch {}
      roi = null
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
    loopGen++
    try { reader && reader.cancel() } catch {}
    reader = m.readable.getReader()
    roi = null; lastFull = 0; roiMisses = 0
    loop(loopGen, m.dicts || [cfg.dict])
  } else if (m.type === 'dicts') {
    if (reader) { loopGen++; loop(loopGen, m.dicts || [cfg.dict]) }
  } else if (m.type === 'detect') {
    const t0 = performance.now()
    const data = new Uint8ClampedArray(m.buffer)
    const dicts = m.dicts || [cfg.dict]
    let markers, usedRoi = false, procPx = m.width * m.height
    if (m.gray) {
      // Follow window on the gray frame: cut the rows out (cheap copy), detect
      // there, map corners back. Measured without it: 127 ms per 640×480 frame
      // in the worker — enough to starve the engine (13 → 6 fps).
      const now = performance.now()
      const w = m.width, h = m.height
      const useRoi = !!groi && (now - glastFull < cfg.fullEveryMs) && groi.w * groi.h <= cfg.roiMaxFraction * w * h
      if (useRoi) {
        const { x, y, w: rw, h: rh } = groi
        const crop = new Uint8ClampedArray(rw * rh)
        for (let r = 0; r < rh; r++) crop.set(data.subarray((y + r) * w + x, (y + r) * w + x + rw), r * rw)
        markers = runGray(crop, rw, rh, dicts)
        for (const mk of markers) mk.corners = mk.corners.map(c => ({ x: c.x + x, y: c.y + y }))
        usedRoi = true; procPx = rw * rh
      } else {
        markers = runGray(data, w, h, dicts)
        glastFull = now
      }
      if (markers.length) { for (const mk of markers) mk.src = mk.corners; groi = nextRoi(markers, w, h); groiMisses = 0 }
      else if (usedRoi) { if (++groiMisses >= 3) { groi = null; groiMisses = 0 } }
      for (const mk of markers) delete mk.src
    } else {
      markers = run({ width: m.width, height: m.height, data }, dicts)
    }
    self.postMessage({ type: 'result', seq: m.seq, markers, width: m.width, height: m.height, srcW: m.srcW, srcH: m.srcH,
      kind: m.kind, grabMs: m.grabMs, detMs: performance.now() - t0, roi: usedRoi, pxScale: 1, procPx, mainAt: m.mainAt })
  } else if (m.type === 'stop') {
    loopGen++
    try { reader && reader.cancel() } catch {}
    reader = null; roi = null; groi = null
  }
}
