// ArucoTracking — second marker path next to the 8th Wall image targets
// (docs/marker.md, step 2). Detects ArUco tags of anchored objects in the
// camera image, computes their pose with POSIT and offers the same snap as
// MarkerTracking.computeSnap: camera = tagGeo − R_camera · relCamM.
//
// The pixels never touch the main thread when the browser allows it: a
// MediaStreamTrackProcessor hands the camera track (or the SLAM canvas via
// captureStream) to aruco.worker.js, which scales, reads and detects there.
// Measured in the app on a phone: the same detection cost 7 ms alone and
// 110 ms + 27 ms grab on the busy main thread — the worker is not optional.
// Browsers without MediaStreamTrackProcessor fall back to grabbing on the main
// thread (FrameSource) and detecting in the worker.
//
// Focal length: engine intrinsics while SLAM runs, otherwise the sheet
// calibration (MarkerCalibration). Uses window.BABYLON for vectors when
// present (app convention); the geometry lives in ArucoPose.js.

import { POS } from './vendor/js-aruco2/index.js'
import { anchorOf, arucoKey } from './anchors.js'
import { FrameSource } from './FrameSource.js'
import { focalNorm, saveFocalNorm, Estimator, calibrateFrame } from './MarkerCalibration.js'
import { sheetLayout, parseIds, DEFAULT_SHEET } from './MarkerSheet.js'
import { centerCorners, sideOf, focalFromIntrinsics, focalFromNorm, relCamFromPosit, facingNormalCam,
  distanceM, tagOffsetLocal, geoYaw, yawOf, strideFor, solvePlanarPose } from './ArucoPose.js'

const RADIUS_M = 25           // same activation radius as the image markers
const TICK_MS = 3000          // candidate selection rhythm
const SNAP_MAX_AGE_MS = 250   // a snap older than this is stale
const MIN_CALIB_FRAMES = 100  // accepted frames before "Übernehmen" makes sense
const DICT_CODES = { ARUCO_MIP_36h12: 250, ARUCO: 1024, ARUCO_4X4_1000: 1000 }

export class ArucoTracking {
  /**
   * @param {{worldTracker?:object, arPassthrough?:object, geo:object, appCanvas?:HTMLCanvasElement,
   *          getPlayerLocal:()=>({x:number,z:number}|null), getRecordName?:(id:string)=>string}} o
   */
  constructor({ worldTracker, arPassthrough, geo, appCanvas, getPlayerLocal, getRecordName, getCameraKey = null, getGpsFix = null }) {
    this.getGpsFix = getGpsFix               // () => {lat, lon, accuracy}|null — candidates are measured from here
    this._chosen = new Map()                 // "dict:id" → objId chosen last (hysteresis between twins)
    this._conflictLoggedAt = new Map()       // "dict:id" → performance.now() of the last conflict message
    this.tracker = worldTracker || null
    this.passthrough = arPassthrough || null
    this.getCameraKey = getCameraKey   // () => track label of the running camera — its own calibration counts
    this.geo = geo
    this.appCanvas = appCanvas || null
    this.getPlayerLocal = getPlayerLocal || (() => null)
    this.getRecordName = getRecordName || (id => id)
    // Runtime knobs without rebuild (console): ajnaArucoCfg.maxHz = 10 …
    this.cfg = { radiusM: RADIUS_M, longEdge: 640, minSide: 20, maxHamming: 4, maxHz: 15, budgetMs: 8,
      snap: true, headingSign: 1, thetaOffsetDeg: 0, overlay: true, dict: 'ARUCO_MIP_36h12', worker: true,
      cornerNoisePx: 1.5, relNoiseM: 0.0015,   // unterhalb: Rauschen (langsam folgen), darüber: Bewegung (sofort) — gemessen: 0,6 px / 0,2 mm
      pixelRot: 0,                             // Drehung des Engine-Graubilds gegen die Anzeige (0/90/180/270), am Gerät prüfen
      engineMaxHz: 8,                          // mit laufender Engine: Takt des Detektors (sie braucht die Kerne selbst)
      cameraLatencyMs: 40,                     // Kamerabild ist älter als sein Abholen: Aufnahmezeit = Abholen − das hier
      ambiguousPx: 0.3,                        // Reprojektionsfehler beider Lösungen näher als das → Stetigkeit entscheidet
      searchHz: 4, showUnknown: true,          // ohne bekannte Tags im Umkreis: langsam suchen, Unbekannte grau zeigen
      enginePixels: false,                     // Graubild aus der Engine (CameraPixelArray) statt Canvas — kostete die Engine ~6 fps, s. WorldTracker
      stillPx: 1.5, stillMm: 1.0 }              // still(): ROHE Ecken/Vektor ruhiger als das → Telefon steht
    try { if (localStorage.getItem('ajna.aruco.enginePixels') === '1') this.cfg.enginePixels = true } catch {}
    try { window.ajnaArucoCfg = this.cfg } catch {}
    this.enabled = false
    this.frames = new FrameSource({
      getVideo: () => this.passthrough?.video || null,
      getCanvas: () => (this.tracker?.active && this.tracker.canvas) || null,
      longEdge: this.cfg.longEdge,
    })
    this._posits = new Map()      // `${mm}|${f}` → POS.Posit
    this._smooth = new Map()      // tag key → { corners, rel } — geglättete Werte gegen das Eckenrauschen
    this._jit = { rawPx: [], smoothPx: [], relMm: [] }   // Zitter-Diagnose je Erkennung (letzte 45)
    this._objects = []
    this._cands = new Map()       // "dict:id" → [{objId, lat, lon, alt, headingDeg, tag, d, conflict}] nearest first
    this._anchored = null
    this._ignored = new Set()     // "dict:id" für diese Sitzung ausgeblendet (Antippen → Ignorieren)
    this.telemetryFresh = null    // (objId) => boolean, vom MobileAnchorWriter gesetzt
    this._raf = 0
    this._frameNo = 0
    this._stride = 1
    this._cost = { grabMs: 0, detMs: 0 }
    this._last = null             // { at, frame, detections, snap }
    this._calib = null
    this._canvas = null
    this._drawn = false
    this._worker = null
    this._mode = null             // 'stream' | 'grab' | null
    this._streamKey = null        // which track feeds the worker
    this._captured = null         // canvas.captureStream() we created, to stop later
    this._pending = 0             // grab mode: buffers in flight
    this._pixSeq = 0              // engine pixel path: last frame handed to the worker
    this._pixAt = 0
    this._sentCfg = ''
    this._dictsSent = ''
    this._timer = setInterval(() => this._tick(), TICK_MS)
  }

  /** Object list (O(1); the selection runs in the tick). */
  refresh(objects) { this._objects = objects || [] }

  /** Settings switch. The loop itself is started/stopped by the AR mode (start/stop). */
  setEnabled(on) {
    this.enabled = !!on
    if (!this.enabled && !this._calib) this.stop()
    else if (this.enabled) this._tick()
  }

  get running() { return !!this._raf }

  /** Start (AR view active). Idempotent. */
  start() {
    if (this._raf) return
    this._tick()
    const loop = () => { this._raf = requestAnimationFrame(loop); this._frame() }
    this._raf = requestAnimationFrame(loop)
  }

  stop() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0 }
    this._stopStream()
    if (this._worker) { this._worker.terminate(); this._worker = null }
    this._mode = null; this._pending = 0; this._sentCfg = ''; this._dictsSent = ''
    this._last = null
    this._clearOverlay()
  }

  // ── candidates: anchored objects with ArUco tags, nearest to the GPS fix ─
  _tick() {
    if (!this.geo?.origin) return
    // Reference point = the GPS fix, not the player's scene position. After a
    // snap to the WRONG twin (same tag ID at two places 5 km apart, 09.12.2026)
    // the player stood at the twin, the twin was "nearest", and the GPS gate
    // rejected the real fix as 5 km off — a self-locking mistake.
    let g = null
    try { g = this.getGpsFix?.() } catch {}
    const fromGps = !!g && Number.isFinite(g.lat) && Number.isFinite(g.lon)
    const p = fromGps ? this.geo.toLocal(g.lat, g.lon, 0) : this.getPlayerLocal?.()
    if (!p) return
    const acc = fromGps && Number.isFinite(g.accuracy) ? g.accuracy : null
    // Inside this radius two objects with the same ID are a CONFLICT; it grows
    // with the GPS error (indoors 100 m "accuracy" meant 300 m of drift).
    const radius = Math.max(this.cfg.radiusM, acc ? 2 * acc : 0)
    const cands = new Map()
    let anchored = 0, nearestM = Infinity, nearestId = null
    for (const o of this._objects) {
      if (!o || !Number.isFinite(o.lat) || !Number.isFinite(o.lon)) continue
      const a = anchorOf(o)
      if (!a) continue
      const tags = a.tags.filter(t => t.kind === 'aruco')
      if (!tags.length) continue
      const l = this.geo.toLocal(o.lat, o.lon, 0)
      const d = Math.hypot(l.x - p.x, l.z - p.z)
      anchored++
      if (d < nearestM) { nearestM = d; nearestId = o.id }
      const alt = a.legacy?.alt != null ? a.legacy.alt : (Number.isFinite(o.altitude) ? o.altitude : 1.2)
      const headingDeg = a.legacy?.headingDeg != null ? a.legacy.headingDeg : (+o.heading || 0)
      for (const tag of tags) {
        const key = arucoKey(tag)
        const list = cands.get(key) || []
        list.push({ objId: o.id, lat: o.lat, lon: o.lon, alt, headingDeg, tag, mode: a.mode, d, conflict: null })
        cands.set(key, list)
      }
    }
    // Only objects inside the radius can be the tag in view: the same print
    // shown 6.6 km from its only object (09.12.2026) must stay "unknown" instead
    // of snapping the player across town. Among those the nearest wins; a second
    // one inside is a conflict: drawn red, logged; the previous choice holds
    // while it stays inside, so GPS jitter does not flip between twins.
    for (const [key, all] of cands) {
      all.sort((a, b) => a.d - b.d)
      const inside = all.filter(c => c.d <= radius)
      if (!inside.length) { cands.delete(key); continue }
      if (inside.length > 1) {
        const prev = inside.find(c => c.objId === this._chosen.get(key))
        if (prev && prev !== inside[0]) { inside.splice(inside.indexOf(prev), 1); inside.unshift(prev) }
        inside[0].conflict = inside.slice(1).map(c => c.objId)
        this._logConflict(key, inside[0], radius)
      }
      this._chosen.set(key, inside[0].objId)
      cands.set(key, inside)
    }
    this._cands = cands
    this._anchored = { count: anchored, nearestM: Number.isFinite(nearestM) ? nearestM : null, nearestId, radiusM: radius, ref: fromGps ? 'gps' : 'player' }
  }

  /** Once a minute per tag: console and the message log (window.ajnaLog). */
  _logConflict(key, c, radius) {
    const now = performance.now()
    if (now - (this._conflictLoggedAt.get(key) || 0) < 60000) return
    this._conflictLoggedAt.set(key, now)
    const names = [c.objId, ...c.conflict].map(id => this.getRecordName(id)).join(', ')
    const text = `Marker-Konflikt: Tag ${key} gehört zu mehreren Objekten im Umkreis von ${Math.round(radius)} m (${names}) – das nächste gilt.`
    console.warn('[marker]', text)
    try { if (typeof window !== 'undefined') window.ajnaLog?.push?.(text, 'system') } catch {}
  }

  _dicts() {
    if (this._calib) return [this._calib.dict]
    // immer suchen: das Vorgabe-Wörterbuch plus die der Kandidaten
    return [...new Set([this.cfg.dict, ...[...this._cands.keys()].map(k => k.split(':')[0])])]
  }

  /** Effective detector rate: full when something is anchored nearby, slow search otherwise. */
  _rate() {
    const base = this._cands.size ? this.cfg.maxHz : Math.min(this.cfg.maxHz, this.cfg.searchHz)
    return this.tracker?.active ? Math.min(base, this.cfg.engineMaxHz || base) : base
  }

  // ── worker plumbing ──────────────────────────────────────────────────────
  _ensureWorker() {
    if (this._worker) return this._worker
    const w = new Worker(new URL('./aruco.worker.js', import.meta.url), { type: 'module' })
    w.onmessage = (e) => this._onWorker(e.data)
    w.onerror = (e) => console.warn('[aruco] worker:', e.message || e)
    this._worker = w
    return w
  }

  _syncWorkerCfg() {
    const w = this._ensureWorker()
    const c = JSON.stringify({ dict: this.cfg.dict, maxHamming: this.cfg.maxHamming, longEdge: this.cfg.longEdge, maxHz: this._rate() })
    if (c !== this._sentCfg) { w.postMessage({ type: 'config', cfg: JSON.parse(c) }); this._sentCfg = c }
  }

  /** The track to detect on: passthrough camera, or the SLAM canvas via captureStream()
   *  (only when the engine offers no pixel array — see _pumpPixels). */
  _trackSource() {
    if (this.tracker?.active && this.tracker.pixels) { this._stopCaptured(); return null }
    if (this.tracker?.active && this.tracker.canvas) {
      const c = this.tracker.canvas
      if (!this._captured || this._captured.canvas !== c) {
        this._stopCaptured()
        try { const stream = c.captureStream(30); this._captured = { canvas: c, stream } } catch { this._captured = null }
      }
      const t = this._captured?.stream?.getVideoTracks?.()[0]
      if (t && t.readyState === 'live') return { track: t, key: 'canvas:' + (c.id || 'slam'), kind: 'canvas' }
    } else {
      this._stopCaptured()
      const t = this.passthrough?.stream?.getVideoTracks?.()[0]
      if (t && t.readyState === 'live') return { track: t, key: 'video:' + t.id, kind: 'video' }
    }
    return null
  }

  _stopCaptured() {
    if (this._captured) { try { this._captured.stream.getTracks().forEach(t => t.stop()) } catch {}; this._captured = null }
  }

  _stopStream() {
    if (this._worker && this._streamKey) { try { this._worker.postMessage({ type: 'stop' }) } catch {} }
    this._streamKey = null
    this._stopCaptured()
  }

  /** Keep the worker fed from the current source; returns true when streaming. */
  _ensureStream(dicts) {
    const src = this._trackSource()
    if (!src) { if (this._streamKey) this._stopStream(); return false }
    this._syncWorkerCfg()
    const dictKey = dicts.join(',')
    if (src.key !== this._streamKey) {
      let readable
      try { readable = new MediaStreamTrackProcessor({ track: src.track }).readable } catch (e) { console.warn('[aruco] track processor:', e?.message || e); return false }
      this._worker.postMessage({ type: 'stream', readable, dicts }, [readable])
      this._streamKey = src.key
      this._streamKind = src.kind
      this._dictsSent = dictKey
    } else if (dictKey !== this._dictsSent) {
      this._worker.postMessage({ type: 'dicts', dicts })
      this._dictsSent = dictKey
    }
    return true
  }

  // ── per frame (main thread): source watching, fallback grab, overlay ─────
  _frame() {
    this._frameNo++
    if (!this.enabled && !this._calib) return
    const dicts = this._dicts()
    // Engine läuft: ihr Graustufenbild je Frame (CameraPixelArray) statt Canvas-Readback.
    if (this.tracker?.active && this.tracker.pixels) {
      if (this._streamKey) this._stopStream()
      this._mode = 'pixels'
      this._pumpPixels(dicts)
      return
    }
    const canStream = this.cfg.worker && typeof MediaStreamTrackProcessor === 'function'
    if (canStream && this._ensureStream(dicts)) { this._mode = 'stream'; return }
    // Fallback: grab on the main thread, detect in the worker.
    this._mode = 'grab'
    if (this._frameNo % this._stride) return
    if (this._pending > 0) return
    this.frames.longEdge = this.cfg.longEdge
    const frame = this.frames.grab()
    if (!frame) { if (this._last) { this._last = null; this._clearOverlay() } return }
    this._syncWorkerCfg()
    this._pending++
    this._grabKind = frame.kind
    const buffer = frame.img.data.buffer
    this._worker.postMessage({ type: 'detect', seq: this._frameNo, buffer, width: frame.width, height: frame.height,
      srcW: frame.srcW, srcH: frame.srcH, kind: frame.kind, grabMs: frame.grabMs, dicts, mainAt: performance.now() }, [buffer])
  }

  // Engine pixel path: hand the latest luminance frame to the worker, paced by maxHz.
  _pumpPixels(dicts) {
    const px = this.tracker.pixels
    if (!px || px.seq === this._pixSeq || this._pending > 0) return
    const now = performance.now()
    if (now - this._pixAt < 1000 / this._rate()) return
    this._pixSeq = px.seq; this._pixAt = now
    const { rows, cols, rowBytes, pixels } = px
    const t0 = performance.now()
    let data
    if (rowBytes === cols) data = new Uint8ClampedArray(pixels)
    else { data = new Uint8ClampedArray(rows * cols); for (let r = 0; r < rows; r++) data.set(pixels.subarray(r * rowBytes, r * rowBytes + cols), r * cols) }
    this._syncWorkerCfg()
    this._pending++
    this._grabKind = 'pixels'
    this._worker.postMessage({ type: 'detect', gray: true, seq: this._frameNo, buffer: data.buffer, width: cols, height: rows,
      srcW: cols, srcH: rows, kind: 'pixels', grabMs: performance.now() - t0, dicts, mainAt: now }, [data.buffer])
  }

  // Engine pixel frame → display orientation (cfg.pixelRot), corners and size.
  _rotatePixelFrame(m) {
    const rot = ((this.cfg.pixelRot % 360) + 360) % 360
    if (!rot) return
    const w = m.width, h = m.height
    const f = rot === 90 ? (c) => ({ x: h - c.y, y: c.x }) : rot === 180 ? (c) => ({ x: w - c.x, y: h - c.y }) : (c) => ({ x: c.y, y: w - c.x })
    for (const mk of (m.markers || [])) mk.corners = mk.corners.map(f)
    if (rot !== 180) { m.width = h; m.height = w; m.srcW = h; m.srcH = w }
  }

  _onWorker(m) {
    if (!m) return
    if (m.kind === 'pixels') this._rotatePixelFrame(m)
    if (m.type === 'error') { console.warn('[aruco] worker:', m.message); return }
    if (m.type !== 'result') return
    if (m.seq != null) this._pending = Math.max(0, this._pending - 1)
    const frame = { width: m.width, height: m.height, srcW: m.srcW, srcH: m.srcH, kind: m.kind || this._streamKind || this._grabKind || 'video' }
    this._cost = { grabMs: m.grabMs || 0, detMs: m.detMs || 0, roi: !!m.roi, procPx: m.procPx || 0 }
    const pxScale = m.pxScale || 1
    for (const mk of (m.markers || [])) mk.pxScale = pxScale
    if (this._mode === 'grab') this._stride = strideFor((m.grabMs || 0), this.cfg.budgetMs)   // only the grab costs the main thread now
    const markers = m.markers || []
    if (this._calib) {
      const r = calibrateFrame(this._calib.est, this._calib.sheet, markers.filter(x => x.dict === this._calib.dict), frame.width, frame.height)
      this._calib.shift = r.shift; this._calib.known = r.known
      try { this._calib.onUpdate?.(this.calibrationStatus()) } catch {}
    }
    const detections = this.enabled ? this._match(markers, frame) : []
    // Aufnahmezeit auf der Uhr des Hauptthreads: Worker-Epoche umgerechnet,
    // minus Kameralatenz; im Hauptthread-Grab die eigene Abholzeit.
    const capturedAt = m.atEpoch ? (m.atEpoch - performance.timeOrigin - this.cfg.cameraLatencyMs) : (m.mainAt || performance.now())
    for (const d of detections) d.capturedAt = capturedAt
    // Unbekannte Tags (kein verankertes Objekt dazu im Umkreis): zum Antippen anbieten.
    const known = new Set(detections.map(d => d.key))
    const unknown = this.enabled ? markers
      .filter(mk => !known.has(`${mk.dict}:${mk.id}`) && !this._ignored.has(`${mk.dict}:${mk.id}`) && sideOf(mk.corners) * (mk.pxScale || 1) >= this.cfg.minSide)
      .map(mk => ({ key: `${mk.dict}:${mk.id}`, dict: mk.dict, id: mk.id, corners: mk.corners, side: sideOf(mk.corners), hamming: mk.hamming, capturedAt, frame })) : []
    this._last = { at: performance.now(), capturedAt, frame, detections, unknown, snap: this._snapFrom(detections) }
    if (this.cfg.overlay) this._draw()
  }

  _posit(sizeMm, f) {
    const key = `${sizeMm}|${Math.round(f)}`
    let p = this._posits.get(key)
    if (!p) {
      if (this._posits.size > 32) this._posits.clear()
      p = new POS.Posit(sizeMm, f)
      this._posits.set(key, p)
    }
    return p
  }

  _focal(frame) {
    const intr = this.tracker?.active ? this.tracker.reality?.intrinsics : null
    if (intr && frame.kind === 'pixels' && this.tracker.canvas) {
      // Intrinsics gelten für die Canvas (Cover-Ausschnitt des Kamerabilds);
      // das Graubild ist das ganze Kamerabild → Brennweite durch den Cover-Faktor.
      const c = this.tracker.canvas
      const fCanvas = focalFromIntrinsics(intr, c.width, c.height)
      const cover = Math.max(c.width / frame.srcW, c.height / frame.srcH)
      if (fCanvas && cover > 0) return { f: fCanvas / cover * (frame.width / frame.srcW), source: 'engine' }
    }
    const fi = intr ? focalFromIntrinsics(intr, frame.width, frame.height) : null
    if (fi) return { f: fi, source: 'engine' }
    const { fn, calibrated } = focalNorm(undefined, this._cameraKey())
    return { f: focalFromNorm(fn, frame.width, frame.height), source: calibrated ? 'calibrated' : 'default' }
  }

  /** The camera whose calibration applies: the passthrough's track label. With
   *  the engine running the picture is ITS canvas or pixel array — the camera it
   *  opened (WorldTracker pins the chosen one); its intrinsics come first anyway. */
  _cameraKey() {
    if (this.tracker?.active) return this.tracker.cameraLabel || null
    try { return this.getCameraKey?.() || null } catch { return null }
  }

  // Motion-adaptive smoothing: a change below the threshold is treated as
  // detector noise and followed slowly, a larger change is real motion and
  // taken almost at once. Keeps a still scene still without lag when moving.
  _smoothCorners(key, corners) {
    const s = this._smooth.get(key) || {}
    const prev = s.corners
    let out = corners
    if (prev && prev.length === corners.length) {
      let maxD = 0
      for (let i = 0; i < 4; i++) maxD = Math.max(maxD, Math.hypot(corners[i].x - prev[i].x, corners[i].y - prev[i].y))
      const a = maxD < this.cfg.cornerNoisePx ? 0.25 : 0.85
      out = corners.map((c, i) => ({ x: prev[i].x + (c.x - prev[i].x) * a, y: prev[i].y + (c.y - prev[i].y) * a }))
      let maxS = 0
      for (let i = 0; i < 4; i++) maxS = Math.max(maxS, Math.hypot(out[i].x - prev[i].x, out[i].y - prev[i].y))
      this._jit.rawPx.push(maxD); this._jit.smoothPx.push(maxS)
      if (this._jit.rawPx.length > 45) { this._jit.rawPx.shift(); this._jit.smoothPx.shift() }
    }
    s.corners = out; this._smooth.set(key, s)
    return out
  }
  // Planar pose ambiguity: POSIT offers two solutions with opposite tilt and
  // nearly equal error for a near-frontal tag; noise picks either, so the tilt
  // flipped between frames ("Neigen kehrt sich um"). Prefer the solution whose
  // facing normal continues the previous one, unless its error is far worse.
  _resolveAmbiguity(key, pose, centred, sizeMm, f, posit) {
    const s = this._smooth.get(key) || {}
    // Mehrere Startpunkte, Levenberg-Marquardt auf den vier Ecken, der kleinste
    // Reprojektionsfehler gewinnt; im Zweifel die Stetigkeit der Normale.
    const r = solvePlanarPose(centred, sizeMm, f, posit, { prevNormal: s.normal || null, ambiguousPx: this.cfg.ambiguousPx })
    s.normal = facingNormalCam(r.R); this._smooth.set(key, s)
    return { bestRotation: r.R, bestTranslation: r.t, bestError: r.rms, rmsA: r.rms, rmsB: r.rmsAlt, flipped: r.flipped, minima: r.minima }
  }

  _smoothRel(key, rel) {
    const s = this._smooth.get(key) || {}
    const prev = s.rel
    let out = rel
    if (prev) {
      const d = Math.hypot(rel.x - prev.x, rel.y - prev.y, rel.z - prev.z)
      const a = d < this.cfg.relNoiseM ? 0.2 : 0.8
      out = { x: prev.x + (rel.x - prev.x) * a, y: prev.y + (rel.y - prev.y) * a, z: prev.z + (rel.z - prev.z) * a }
      this._jit.relMm.push(Math.hypot(out.x - prev.x, out.y - prev.y, out.z - prev.z) * 1000)
      if (this._jit.relMm.length > 45) this._jit.relMm.shift()
    }
    s.rel = out; this._smooth.set(key, s)
    return out
  }

  _match(markers, frame) {
    const out = []
    if (!markers.length) { this._smooth.clear(); return out }
    const { f, source } = this._focal(frame)
    const seen = new Set()
    for (const m of markers) {
      const side = sideOf(m.corners)
      if (side * (m.pxScale || 1) < this.cfg.minSide) continue   // minimum in PROCESSED pixels (follow window is sharper)
      const key = `${m.dict}:${m.id}`
      const list = this._cands.get(key)
      if (!list || !list.length) continue
      const cand = list[0]
      seen.add(key)
      m.corners = this._smoothCorners(key, m.corners)
      const centred = centerCorners(m.corners, frame.width, frame.height)
      const posit = this._posit(cand.tag.sizeM * 1000, f)
      const pose = this._resolveAmbiguity(key, null, centred, cand.tag.sizeM * 1000, f, posit)
      if (!pose || !pose.bestTranslation) continue
      out.push({ key, objId: cand.objId, cand, conflict: !!cand.conflict, corners: m.corners, side, hamming: m.hamming,
        pose, f, fSource: source, distM: distanceM(pose.bestTranslation) })
    }
    for (const k of this._smooth.keys()) if (!seen.has(k)) this._smooth.delete(k)   // lost tags start fresh
    return out
  }

  _snapFrom(detections) {
    // Mobile Tags (Roboter, Wagen) sind keine Referenz für den Spieler — sie
    // folgen dem Objekt, nicht umgekehrt (docs/marker.md, Fixiert/Mobil).
    // Ausnahme: frische Telemetrie — dann steht das Objekt dort, wo sein Agent
    // es meldet, und der Tag darf den Spieler setzen wie ein fester.
    detections = (detections || []).filter(d => d.cand?.mode !== 'mobile' || this.telemetryFresh?.(d.objId))
    if (!this.cfg.snap || !detections.length) return null
    const best = detections.reduce((a, b) => (b.side > a.side ? b : a))
    const B = (typeof window !== 'undefined' && window.BABYLON) || null
    const vec = (v) => B ? new B.Vector3(v.x, v.y, v.z) : { x: v.x, y: v.y, z: v.z }
    const rel = this._smoothRel(best.key, relCamFromPosit(best.pose.bestTranslation))
    const c = best.cand
    const base = this.geo.toLocalRef(c.lat, c.lon, c.alt, 'ground')
    const off = tagOffsetLocal(c.tag.pose, c.headingDeg)
    const markerLocal = vec({ x: base.x + off.x, y: base.y + off.y, z: base.z + off.z })
    // Yaw correction for the SLAM frame: facing normal of the tag rotated by the
    // engine's camera rotation vs. the geo heading. Null without the engine.
    let theta = null
    const r = this.tracker?.active ? this.tracker.reality : null
    if (B && r && r.rotation) {
      const n = facingNormalCam(best.pose.bestRotation)
      const q = new B.Quaternion(r.rotation.x, r.rotation.y, r.rotation.z, r.rotation.w)
      const m = new B.Matrix(); B.Matrix.FromQuaternionToRef(q, m)
      const nw = B.Vector3.TransformNormal(new B.Vector3(n.x, n.y, n.z), m)
      theta = geoYaw(c.headingDeg + (c.tag.pose.ry || 0), this.cfg.headingSign, this.cfg.thetaOffsetDeg) - yawOf(nw)
    }
    return { kind: 'aruco', markerId: c.objId, tagKey: best.key, relCamM: vec(rel), markerLocal, theta, upm: null,
      distM: best.distM, side: best.side, fSource: best.fSource, mode: c.mode }
  }

  /** Fresh snap of the last detection or null — same shape as MarkerTracking.computeSnap
   *  plus kind/tagKey/distM; `upm` is null (no SLAM scale measured) and `theta` is
   *  null without the engine. */
  snap() {
    const l = this._last
    if (!l || !l.snap || performance.now() - l.at > SNAP_MAX_AGE_MS) return null
    return l.snap
  }

  /**
   * Yaw correction (rad) for a camera rotation q (Babylon quaternion): how far
   * the tag's facing normal, rotated by q, misses the object's heading. Adding
   * it to the camera yaw makes virtual and real tag face the same way — the
   * marker becomes the compass. Null without a fresh detection; `at` is the
   * detection's timestamp so callers apply each detection once.
   * @returns {{delta:number, at:number}|null}
   */
  yawDelta(q) {
    const l = this._last
    if (!l || !l.detections?.length || performance.now() - l.at > SNAP_MAX_AGE_MS) return null
    const B = (typeof window !== 'undefined' && window.BABYLON) || null
    if (!B || !q) return null
    const fixed = l.detections.filter(d => d.cand?.mode !== 'mobile' || this.telemetryFresh?.(d.objId))
    if (!fixed.length) return null
    const best = fixed.reduce((a, b) => (b.side > a.side ? b : a))
    const n = facingNormalCam(best.pose.bestRotation)
    const m = new B.Matrix(); B.Matrix.FromQuaternionToRef(q, m)
    const nw = B.Vector3.TransformNormal(new B.Vector3(n.x, n.y, n.z), m)
    const c = best.cand
    let d = geoYaw(c.headingDeg + (c.tag.pose.ry || 0), this.cfg.headingSign, this.cfg.thetaOffsetDeg) - yawOf(nw)
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    this._lastYaw = { deltaDeg: d * 180 / Math.PI, normalWorldYawDeg: yawOf(nw) * 180 / Math.PI, headingDeg: c.headingDeg, at: l.at }
    return { delta: d, at: l.at }
  }

  /** Fresh detections of the last processed frame (for other consumers). */
  detections() {
    const l = this._last
    return l && performance.now() - l.at <= SNAP_MAX_AGE_MS ? l.detections : []
  }

  /** Fresh tags without an anchored object: { key, dict, id, corners, side }. */
  unknownDetections() {
    const l = this._last
    return l && performance.now() - l.at <= 1500 ? (l.unknown || []) : []
  }

  /** Hide a tag for this session (dict:id). */
  ignore(key) { this._ignored.add(key) }

  /** Which tag (known or unknown) lies under a screen point (CSS px of the AR view)? */
  tapTest(x, y, marginPx = 14) {
    const l = this._last
    if (!l || performance.now() - l.at > 1500) return null
    const c = this._canvas
    const viewW = c?.clientWidth || window.innerWidth, viewH = c?.clientHeight || window.innerHeight
    const boxes = this._viewBoxes(l.frame, viewW, viewH, c)
    const inside = (corners) => boxes.some(b => {
      const c = b.clip
      if (x < c.x || x > c.x + c.w || y < c.y || y > c.y + c.h) return false
      const P = corners.map(p => { const s = this.frames.toScreen(l.frame, p.x, p.y, b.w, b.h); return { x: b.x + s.x, y: b.y + s.y } })
      // point in convex quad with margin: inside if left of every edge (either winding) — test both
      let pos = 0, neg = 0
      for (let i = 0; i < 4; i++) {
        const a = P[i], b = P[(i + 1) % 4]
        const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
        const dist = cross / len
        if (dist >= -marginPx) pos++
        if (dist <= marginPx) neg++
      }
      return pos === 4 || neg === 4
    })
    for (const d of l.detections || []) if (inside(d.corners)) return { kind: 'known', det: d }
    for (const u of l.unknown || []) if (inside(u.corners)) return { kind: 'unknown', det: u }
    return null
  }

  /** Pose of an unknown tag for a given edge length: { pose: {bestRotation, bestTranslation, bestError}, capturedAt, f }. */
  poseForUnknown(u, sizeM) {
    const frame = u.frame || this._last?.frame   // the frame the corners came from — the dialog takes seconds
    if (!frame) return null
    const { f, source } = this._focal(frame)
    const centred = centerCorners(u.corners, frame.width, frame.height)
    const r = solvePlanarPose(centred, sizeM * 1000, f, this._posit(sizeM * 1000, f))
    return { pose: { bestRotation: r.R, bestTranslation: r.t, bestError: r.rms }, capturedAt: u.capturedAt ?? this._last?.capturedAt, f, fSource: source, rms: r.rms }
  }

  /** True while a fresh tag is in view and its corners have not moved for the
   *  last few detections: the tag says "the phone is still" more reliably than
   *  the orientation sensor, whose noise (0.2°/frame measured) is what makes a
   *  resting scene tremble. */
  still() {
    const l = this._last
    if (!l || !l.detections?.length || performance.now() - l.at > SNAP_MAX_AGE_MS) return false
    // RAW corner moves: the smoothed ones hide a slow pan (0.25 × raw) and kept
    // the heavy smoothing on while panning — "die Inhalte ziehen nach".
    const px = this._jit.rawPx.slice(-3), mm = this._jit.relMm.slice(-3)
    if (px.length < 3) return false
    return Math.max(...px) < this.cfg.stillPx && Math.max(...mm) < this.cfg.stillMm
  }

  /** Jitter per detection over the last ~3 s: corner moves raw/smoothed (px of
   *  the processing frame), smoothed relative vector moves (mm). p50 and max. */
  jitter() {
    const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) }
    const j = this._jit
    return { n: j.rawPx.length, rawPxP50: q(j.rawPx, 0.5), rawPxMax: q(j.rawPx, 1), smoothPxP50: q(j.smoothPx, 0.5), smoothPxMax: q(j.smoothPx, 1),
      relMmP50: q(j.relMm, 0.5), relMmMax: q(j.relMm, 1) }
  }

  /** The engine's focal length per long canvas edge — to compare with the sheet
   *  calibration of the same camera (the canvas is a cover crop of the picture:
   *  in portrait with a taller canvas the long edges coincide). */
  _engineFn() {
    const intr = this.tracker?.active ? this.tracker.reality?.intrinsics : null
    const c = this.tracker?.canvas
    if (!intr || !c) return null
    const f = focalFromIntrinsics(intr, c.width, c.height)
    return f ? +(f / Math.max(c.width, c.height)).toFixed(4) : null
  }

  stats() {
    const camera = this._cameraKey()
    const { fn, calibrated } = focalNorm(undefined, camera)
    const src = this._mode === 'pixels' && this.tracker?.pixels ? { kind: 'pixels', w: this.tracker.pixels.cols, h: this.tracker.pixels.rows } : this.frames.source()
    return { running: this.running, enabled: this.enabled, mode: this._mode, pixelRot: this.cfg.pixelRot, stride: this._mode === 'grab' ? this._stride : 1,
      maxHz: this.cfg.maxHz, grabMs: this._cost.grabMs, detMs: this._cost.detMs, roi: !!this._cost.roi, procPx: this._cost.procPx || 0,
      source: src ? `${src.kind} ${src.w}×${src.h}` : null, frame: this._last?.frame ? `${this._last.frame.width}×${this._last.frame.height}` : null,
      candidates: this._cands.size, anchoredObjects: this._anchored?.count ?? 0, nearestAnchoredM: this._anchored?.nearestM ?? null,
      nearestAnchoredId: this._anchored?.nearestId ?? null, radiusM: this._anchored?.radiusM ?? this.cfg.radiusM, candidateRef: this._anchored?.ref ?? null,
      conflicts: (this._last?.detections || []).filter(d => d.conflict).map(d => d.key),
      fn, calibrated, camera, engineFn: this._engineFn(), fSource: this._last?.detections?.[0]?.fSource || null, detections: this._last?.detections?.length || 0,
      unknown: (this._last?.unknown || []).map(u => u.key), rateHz: this._rate(),
      calibrating: !!this._calib, headingSign: this.cfg.headingSign, thetaOffsetDeg: this.cfg.thetaOffsetDeg,
      yaw: this._lastYaw || null, yawFixDeg: typeof this.getYawFix === 'function' ? this.getYawFix() : null,
      jitter: this.jitter(), still: this.still() }
  }

  // ── calibration with the printed sheet ───────────────────────────────────
  /** @param {{ids?:string, mm?:number, cols?:number, gapMm?:number, onUpdate?:(s:object)=>void}} o */
  startCalibration({ ids = DEFAULT_SHEET.ids, mm = DEFAULT_SHEET.mm, cols = DEFAULT_SHEET.cols, gapMm = DEFAULT_SHEET.gapMm, onUpdate } = {}) {
    const dict = this.cfg.dict
    const markSize = dict === 'ARUCO' ? 7 : 8
    const sheet = sheetLayout({ ids: parseIds(ids, DICT_CODES[dict] || 250), mm, cols, gapMm, markSize })
    this._calib = { dict, sheet, est: new Estimator({ provisionalF: this.cfg.longEdge }), shift: 0, known: 0, onUpdate }
    this.start()
  }

  calibrationStatus() {
    const c = this._calib
    if (!c) return null
    const f = c.est.f()
    const longEdge = this._last?.frame ? Math.max(this._last.frame.width, this._last.frame.height) : this.cfg.longEdge
    const r = c.est.last
    return { f, fn: f ? f / longEdge : null, accepted: c.est.accepted(), rejectedTilt: c.est.rejected.tilt, rejectedRms: c.est.rejected.rms,
      median: c.est.median(), spread: c.est.spread(), tilt: r?.tilt ?? null, rms: r?.rms ?? null, ok: !!r?.ok, why: r?.why || null,
      known: c.known, shift: c.shift, ready: c.est.accepted() >= MIN_CALIB_FRAMES }
  }

  /** End the calibration; with save=true the result becomes the device's focal
   *  length (f per long edge). Returns the final status or null. */
  finishCalibration(save) {
    const s = this.calibrationStatus()
    if (save && s?.fn) saveFocalNorm(s.fn, undefined, this._cameraKey())
    this._calib = null
    if (!this.enabled) this.stop()
    return s
  }

  // ── overlay: outline + name + distance on detected tags ──────────────────
  /**
   * Where the camera image is shown, in CSS px of the view: one box per eye in
   * the stereo split (StereoView puts a copy of the picture — the passthrough
   * video's stream or the SLAM canvas's capture — into a clipping box
   * `.stereo-eye-video` per half; the copy reaches beyond the box: the mapping
   * is the copy's, the clip the box's), else the whole view.
   */
  _viewBoxes(frame, viewW, viewH, ref) {
    const all = { x: 0, y: 0, w: viewW, h: viewH }
    const whole = [{ ...all, clip: all }]
    const host = this.appCanvas?.parentElement
    const wraps = host?.querySelectorAll?.('.stereo-eye-video')
    if (!wraps?.length) return whole
    const base = ref?.getBoundingClientRect?.() || { left: 0, top: 0 }
    const rel = (r) => ({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height })
    const boxes = []
    for (const w of wraps) {
      const copy = w.children?.[0]
      const r = copy?.getBoundingClientRect?.(), cr = w.getBoundingClientRect?.()
      if (!r || !cr || !(r.width > 0) || !(r.height > 0)) continue
      boxes.push({ ...rel(r), clip: rel(cr) })
    }
    return boxes.length ? boxes : whole
  }

  _ensureCanvas() {
    if (this._canvas) return this._canvas
    const c = document.createElement('canvas')
    c.id = 'aruco-overlay'
    Object.assign(c.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', zIndex: '2', pointerEvents: 'none' })
    const parent = this.appCanvas?.parentElement || document.body
    parent.appendChild(c)
    this._canvas = c
    return c
  }

  _clearOverlay() {
    if (this._drawn && this._canvas) {
      this._canvas.getContext('2d').clearRect(0, 0, this._canvas.width, this._canvas.height)
      this._drawn = false
    }
  }

  _draw() {
    const l = this._last
    const dets = l?.detections || []
    const unknown = this.cfg.showUnknown ? (l?.unknown || []) : []
    if (!dets.length && !unknown.length) { this._clearOverlay(); return }
    const c = this._ensureCanvas(), ctx = c.getContext('2d')
    // The AR area is the overlay's own box (the tab bar makes it smaller than the
    // window); sizes from the window would stretch x — measured on the device.
    const viewW = c.clientWidth || window.innerWidth, viewH = c.clientHeight || window.innerHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const W = Math.round(viewW * dpr), H = Math.round(viewH * dpr)
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H }
    ctx.clearRect(0, 0, W, H)
    this._drawn = true
    ctx.lineWidth = 3 * dpr
    ctx.font = `${Math.round(14 * dpr)}px ui-monospace, monospace`
    ctx.textAlign = 'center'
    const boxes = this._viewBoxes(l.frame, viewW, viewH, c)
    const draw = (corners, color, label) => {
      for (const b of boxes) {
        const P = corners.map(p => { const s = this.frames.toScreen(l.frame, p.x, p.y, b.w, b.h); return { x: (b.x + s.x) * dpr, y: (b.y + s.y) * dpr } })
        ctx.save()
        ctx.beginPath(); ctx.rect(b.clip.x * dpr, b.clip.y * dpr, b.clip.w * dpr, b.clip.h * dpr); ctx.clip()   // the copy stays in its eye
        ctx.strokeStyle = color; ctx.beginPath()
        P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
        ctx.closePath(); ctx.stroke()
        if (label) {
          const top = P.reduce((m, q) => (q.y < m.y ? q : m))
          const cx = P.reduce((s, p) => s + p.x, 0) / P.length
          ctx.fillStyle = color; ctx.fillText(label, cx, top.y - 6 * dpr)
        }
        ctx.restore()
      }
    }
    for (const d of dets) draw(d.corners, d.conflict ? '#ff5252' : '#ffcf6f', `${this.getRecordName(d.objId)} · ${d.distM.toFixed(2)} m${d.conflict ? ' · Konflikt' : ''}`)
    ctx.lineWidth = 1.5 * dpr
    for (const u of unknown) draw(u.corners, 'rgba(200,210,220,0.8)', `ID ${u.id} · antippen`)
  }

  dispose() {
    clearInterval(this._timer)
    this.stop()
    this._canvas?.remove(); this._canvas = null
  }
}
