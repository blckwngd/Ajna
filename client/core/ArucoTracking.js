// ArucoTracking — second marker path next to the 8th Wall image targets
// (docs/marker.md, step 2). Detects ArUco tags of anchored objects in the
// camera image, computes their pose with POSIT and offers the same snap as
// MarkerTracking.computeSnap: camera = tagGeo − R_camera · relCamM.
//
// Independent of the engine: the frame comes from FrameSource (passthrough
// <video> or the SLAM canvas), the focal length from the engine's intrinsics
// when it runs, otherwise from the sheet calibration (MarkerCalibration).
//
// Cost control (measured in the spike): grab + detect ≈ 11 ms on a phone with a
// small camera image, ~50 ms with a large one. The loop measures itself and
// runs every Nth frame so that it stays within cfg.budgetMs per rendered frame.
//
// Uses the global window.BABYLON for vectors when present (app convention);
// the geometry itself lives in ArucoPose.js and runs in node tests.

import { AR, POS } from './vendor/js-aruco2/index.js'
import { anchorOf, arucoKey } from './anchors.js'
import { FrameSource } from './FrameSource.js'
import { focalNorm, saveFocalNorm, Estimator, calibrateFrame } from './MarkerCalibration.js'
import { sheetLayout, parseIds, DEFAULT_SHEET } from './MarkerSheet.js'
import { centerCorners, sideOf, focalFromIntrinsics, focalFromNorm, relCamFromPosit, facingNormalCam,
  distanceM, tagOffsetLocal, geoYaw, yawOf, strideFor } from './ArucoPose.js'

const RADIUS_M = 25           // same activation radius as the image markers
const TICK_MS = 3000          // candidate selection rhythm
const SNAP_MAX_AGE_MS = 200   // a snap older than this is stale (detector may run every Nth frame)
const MIN_CALIB_FRAMES = 100  // accepted frames before "Übernehmen" makes sense

export class ArucoTracking {
  /**
   * @param {{worldTracker?:object, arPassthrough?:object, geo:object, appCanvas?:HTMLCanvasElement,
   *          getPlayerLocal:()=>({x:number,z:number}|null), getRecordName?:(id:string)=>string}} o
   */
  constructor({ worldTracker, arPassthrough, geo, appCanvas, getPlayerLocal, getRecordName }) {
    this.tracker = worldTracker || null
    this.passthrough = arPassthrough || null
    this.geo = geo
    this.appCanvas = appCanvas || null
    this.getPlayerLocal = getPlayerLocal || (() => null)
    this.getRecordName = getRecordName || (id => id)
    // Runtime knobs without rebuild (console): ajnaArucoCfg.budgetMs = 4 …
    this.cfg = { radiusM: RADIUS_M, longEdge: 640, minSide: 20, maxHamming: 4, budgetMs: 8,
      snap: true, headingSign: 1, thetaOffsetDeg: 0, overlay: true, dict: 'ARUCO_MIP_36h12' }
    try { window.ajnaArucoCfg = this.cfg } catch {}
    this.enabled = false
    this.frames = new FrameSource({
      getVideo: () => this.passthrough?.video || null,
      getCanvas: () => (this.tracker?.active && this.tracker.canvas) || null,
      longEdge: this.cfg.longEdge,
    })
    this._detectors = new Map()   // dict → AR.Detector
    this._posits = new Map()      // `${mm}|${f}` → POS.Posit
    this._objects = []
    this._cands = new Map()       // "dict:id" → [{objId, lat, lon, alt, headingDeg, tag, d}] nearest first
    this._raf = 0
    this._frameNo = 0
    this._stride = 1
    this._cost = { grabMs: 0, detMs: 0 }
    this._last = null             // { at, frame, detections, snap }
    this._calib = null
    this._canvas = null
    this._drawn = false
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

  /** Start the detection loop (AR view active). Idempotent. */
  start() {
    if (this._raf) return
    this._tick()
    const loop = () => { this._raf = requestAnimationFrame(loop); this._frame() }
    this._raf = requestAnimationFrame(loop)
  }

  stop() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0 }
    this._last = null
    this._clearOverlay()
  }

  // ── candidates: anchored objects with ArUco tags around the player ───────
  _tick() {
    if (!this.geo?.origin) return
    const p = this.getPlayerLocal?.()
    if (!p) return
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
      if (d > this.cfg.radiusM) continue
      const alt = a.legacy?.alt != null ? a.legacy.alt : (Number.isFinite(o.altitude) ? o.altitude : 1.2)
      const headingDeg = a.legacy?.headingDeg != null ? a.legacy.headingDeg : (+o.heading || 0)
      for (const tag of tags) {
        const key = arucoKey(tag)
        const list = cands.get(key) || []
        list.push({ objId: o.id, lat: o.lat, lon: o.lon, alt, headingDeg, tag, mode: a.mode, d })
        cands.set(key, list)
      }
    }
    for (const list of cands.values()) list.sort((a, b) => a.d - b.d)
    this._cands = cands
    this._anchored = { count: anchored, nearestM: Number.isFinite(nearestM) ? nearestM : null, nearestId }
  }

  _detector(dict) {
    let d = this._detectors.get(dict)
    if (!d || d._maxHamming !== this.cfg.maxHamming) {
      d = new AR.Detector({ dictionaryName: dict, maxHammingDistance: this.cfg.maxHamming })
      d._maxHamming = this.cfg.maxHamming
      this._detectors.set(dict, d)
    }
    return d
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
    const fi = intr ? focalFromIntrinsics(intr, frame.width, frame.height) : null
    if (fi) return { f: fi, source: 'engine' }
    const { fn, calibrated } = focalNorm()
    return { f: focalFromNorm(fn, frame.width, frame.height), source: calibrated ? 'calibrated' : 'default' }
  }

  // ── per frame ────────────────────────────────────────────────────────────
  _frame() {
    this._frameNo++
    if (!this.enabled && !this._calib) return
    if (this._frameNo % this._stride) return
    const dicts = this._calib ? [this._calib.dict] : [...new Set([...this._cands.keys()].map(k => k.split(':')[0]))]
    if (!dicts.length) { if (this._last) { this._last = null; this._clearOverlay() } return }   // nothing anchored nearby: no work
    this.frames.longEdge = this.cfg.longEdge
    const frame = this.frames.grab()
    if (!frame) { if (this._last) { this._last = null; this._clearOverlay() } return }
    const t0 = performance.now()
    const markers = []
    for (const dict of dicts) {
      for (const m of this._detector(dict).detect(frame.img)) markers.push({ dict, id: m.id, corners: m.corners, hamming: m.hammingDistance })
    }
    const detMs = performance.now() - t0
    this._cost = { grabMs: frame.grabMs, detMs }
    this._stride = strideFor(frame.grabMs + detMs, this.cfg.budgetMs)
    if (this._calib) {
      const r = calibrateFrame(this._calib.est, this._calib.sheet, markers.filter(m => m.dict === this._calib.dict), frame.width, frame.height)
      this._calib.shift = r.shift; this._calib.known = r.known
      try { this._calib.onUpdate?.(this.calibrationStatus()) } catch {}
    }
    const detections = this.enabled ? this._match(markers, frame) : []
    this._last = { at: performance.now(), frame, detections, snap: this._snapFrom(detections) }
    if (this.cfg.overlay) this._draw()
  }

  _match(markers, frame) {
    const out = []
    if (!markers.length) return out
    const { f, source } = this._focal(frame)
    for (const m of markers) {
      const side = sideOf(m.corners)
      if (side < this.cfg.minSide) continue
      const list = this._cands.get(`${m.dict}:${m.id}`)
      if (!list || !list.length) continue
      const cand = list[0]
      const pose = this._posit(cand.tag.sizeM * 1000, f).pose(centerCorners(m.corners, frame.width, frame.height))
      if (!pose || !pose.bestTranslation) continue
      out.push({ key: `${m.dict}:${m.id}`, objId: cand.objId, cand, corners: m.corners, side, hamming: m.hamming,
        pose, f, fSource: source, distM: distanceM(pose.bestTranslation) })
    }
    return out
  }

  _snapFrom(detections) {
    if (!this.cfg.snap || !detections.length) return null
    const best = detections.reduce((a, b) => (b.side > a.side ? b : a))
    const B = (typeof window !== 'undefined' && window.BABYLON) || null
    const vec = (v) => B ? new B.Vector3(v.x, v.y, v.z) : { x: v.x, y: v.y, z: v.z }
    const rel = relCamFromPosit(best.pose.bestTranslation)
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

  /** Fresh detections of the last processed frame (for other consumers). */
  detections() {
    const l = this._last
    return l && performance.now() - l.at <= SNAP_MAX_AGE_MS ? l.detections : []
  }

  stats() {
    const { fn, calibrated } = focalNorm()
    const src = this.frames.source()
    return { running: this.running, enabled: this.enabled, stride: this._stride, grabMs: this._cost.grabMs, detMs: this._cost.detMs,
      source: src ? `${src.kind} ${src.w}×${src.h}` : null, frame: this._last?.frame ? `${this._last.frame.width}×${this._last.frame.height}` : null,
      candidates: this._cands.size, anchoredObjects: this._anchored?.count ?? 0, nearestAnchoredM: this._anchored?.nearestM ?? null,
      nearestAnchoredId: this._anchored?.nearestId ?? null, radiusM: this.cfg.radiusM,
      fn, calibrated, fSource: this._last?.detections?.[0]?.fSource || null, detections: this._last?.detections?.length || 0,
      calibrating: !!this._calib }
  }

  // ── calibration with the printed sheet ───────────────────────────────────
  /** @param {{ids?:string, mm?:number, cols?:number, gapMm?:number, onUpdate?:(s:object)=>void}} o */
  startCalibration({ ids = DEFAULT_SHEET.ids, mm = DEFAULT_SHEET.mm, cols = DEFAULT_SHEET.cols, gapMm = DEFAULT_SHEET.gapMm, onUpdate } = {}) {
    const dict = this.cfg.dict
    const det = this._detector(dict)
    const sheet = sheetLayout({ ids: parseIds(ids, det.dictionary.codeList.length), mm, cols, gapMm, markSize: det.dictionary.markSize })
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
    if (save && s?.fn) saveFocalNorm(s.fn)
    this._calib = null
    if (!this.enabled) this.stop()
    return s
  }

  // ── overlay: outline + name + distance on detected tags ──────────────────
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
    if (!dets.length && !this._calib) { this._clearOverlay(); return }
    const c = this._ensureCanvas(), ctx = c.getContext('2d')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const viewW = window.innerWidth, viewH = window.innerHeight
    const W = Math.round(viewW * dpr), H = Math.round(viewH * dpr)
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H }
    ctx.clearRect(0, 0, W, H)
    this._drawn = true
    ctx.lineWidth = 3 * dpr
    ctx.font = `${Math.round(14 * dpr)}px ui-monospace, monospace`
    ctx.textAlign = 'center'
    const draw = (corners, color, label) => {
      const P = corners.map(p => { const s = this.frames.toScreen(l.frame, p.x, p.y, viewW, viewH); return { x: s.x * dpr, y: s.y * dpr } })
      ctx.strokeStyle = color; ctx.beginPath()
      P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
      ctx.closePath(); ctx.stroke()
      if (label) {
        const top = P.reduce((a, b) => (b.y < a.y ? b : a))
        const cx = P.reduce((s, p) => s + p.x, 0) / P.length
        ctx.fillStyle = color; ctx.fillText(label, cx, top.y - 6 * dpr)
      }
    }
    for (const d of dets) draw(d.corners, '#ffcf6f', `${this.getRecordName(d.objId)} · ${d.distM.toFixed(2)} m`)
  }

  dispose() {
    clearInterval(this._timer)
    this.stop()
    this._canvas?.remove(); this._canvas = null
  }
}
