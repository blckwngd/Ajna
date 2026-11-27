// StereoView — a Cardboard-style split view of the AR scene, rendered by the
// app itself: the player camera (device orientation + compass) gets Babylon's
// VR rig — two eyes side by side, lens distortion compensated — the shell's
// bars step aside, the screen turns landscape, one tap brings everything back.
//
// Why not WebXR: the WebView has none, and Chrome's immersive-ar needs ARCore,
// which phones Google never certified (Fairphone 5, measured 25.11.2026) do
// not get — Chrome tries to install it and fails. immersive-vr through
// Chrome's own Cardboard runtime does work, but means leaving the app. This
// view needs neither: a phone in a Cardboard/Daydream-style holder is all.
//
// The camera passthrough, if on, is split in two: the same stream in both
// halves (no camera parallax — the objects carry the depth, the picture is
// the backdrop). Touch is off while the split is on (the tap is the exit);
// objects are chosen by gaze — see StereoHud, handed in as `hud`.
//
// Any Babylon camera can carry the VR rig; only Babylon's VR camera classes
// wire the rig-mode hook, so this does the same one line on the player camera.
//
// Handedness: Babylon's VR rig projects every eye LEFT-handed. Our scene is
// right-handed, so view-space points in front have z < 0 and the left-handed
// projection gives them a negative w — both axes flip, the picture is turned
// by 180° (looking down moved the world down; measured 26.11.2026). The rig
// cameras get a right-handed projection here, nothing else changes.
//
// Two camera sources: the passthrough <video> (its stream in a second video)
// and, with SLAM, the engine's WebGL canvas — it cannot be drawn twice and its
// buffer is gone after each frame, but captureStream() hands out a stream that
// two videos show. Which one is live can change while the split is on (SLAM
// switches by distance), so the source is checked twice a second.
//
// One picture, two eyes: the camera image is flat, so it is shown once per
// eye at the same place RELATIVE TO THAT EYE'S LENS CENTRE — the point Babylon's
// VR rig shifts every eye's projection to (lensCenterOffset). Centred in its
// half instead, the two copies lay 7.6 % of the screen apart and never fused
// (Daydream, 27.11.2026). The eye projections use the flat view's camera fov
// (ArFovCalibration matched it to the video) instead of the rig's ~125° VR
// metrics, both scaled by `eyeScale`: 'fill' (default) makes the camera image
// fill the half's height — the flat view's size, the sides cropped by the
// half — a number zooms the flat view's mapping by that factor (0.5: the whole
// camera width in a half, black bands above and below). Video copy and eye
// share one mapping either way.
//
// Sharpness: the app renders at a reduced scale for speed (720 × 326 on the
// phone); magnified by the lenses that is mush, while the DOM text is drawn
// at the screen's 2700 × 1224. The frame rate did not change with the render
// size (12 fps at every level, 27.11.2026 — the scripting is the limit), so
// the split renders at native resolution and puts the level back on exit.
//
// Parent: the player camera hangs under the player node (GPS/marker position).
// Babylon's VR rig copies only the camera's LOCAL position and rotation into
// the eye cameras and leaves them without a parent — the eyes stood at the
// world origin while the player walked away (1.3 m measured on the phone,
// 26.11.2026; it grows with every step). The eyes get the same parent, kept
// in step every frame in case the camera is re-hung.
//
// Landscape and system bars: the WebView ignores screen.orientation.lock and
// fullscreen, so the native Stereo plugin (android/.../view/StereoPlugin.java)
// turns the activity, hides the bars and keeps the screen on; the web calls
// stay as the fallback for a browser.

const HINT_MS = 3000

/**
 * A plain {enter, exit} in front of a Capacitor plugin proxy. The proxy answers
 * EVERY property with a native call — also `then`. Returned from an async
 * function (or awaited), the engine probes `.then`, Android answers
 * "Stereo.then() is not implemented", and the promise never settles: enter()
 * hung forever and the plugin was never called (phone, 26.11.2026).
 */
export function nativeFacade(p) {
  return { enter: () => p.enter(), exit: () => p.exit() }
}

/** The native bridge, when this is the Capacitor app: {enter(), exit()}; null in a browser. */
async function defaultNative() {
  try {
    const { Capacitor, registerPlugin } = await import('@capacitor/core')
    if (!Capacitor?.isNativePlatform?.()) return null
    return nativeFacade(registerPlugin('Stereo'))
  } catch { return null }
}

export class StereoView {
  /**
   * @param {{B: object, getCamera: () => object|null, passthrough?: {video: HTMLVideoElement|null, enabled: boolean}|null,
   *          hud?: {activate: () => void, deactivate: () => void}|null, native?: () => Promise<{enter: () => Promise<void>, exit: () => Promise<void>}|null>,
   *          onEnter?: () => void, onExit?: () => void, doc?: Document, hostClass?: string, eyeScale?: number|'fill',
   *          nativeRender?: boolean}} o
   *   getCamera   the camera to split (the player camera; null → nothing happens)
   *   passthrough ArPassthrough (its <video> is doubled while the split is on)
   *   hud         StereoHud (reticle, title card, gaze-chosen actions); may be set later
   *   native      resolves the Stereo plugin in the app, null elsewhere
   */
  constructor({ B, getCamera, passthrough = null, slam = null, hud = null, native = defaultNative, onEnter = null, onExit = null,
                doc = globalThis.document, hostClass = 'stereo-on', eyeScale = 'fill', nativeRender = true }) {
    this.B = B
    this.getCamera = getCamera
    this.passthrough = passthrough
    this.slam = slam             // WorldTracker: {active, canvas}; its canvas is the camera image while SLAM runs
    this.hud = hud
    this.native = native
    this.onEnter = onEnter
    this.onExit = onExit
    this.doc = doc
    this.hostClass = hostClass
    this._cam = null
    this._overlay = null
    this._hintTimer = null
    this._split = null           // {kind, el, left, right, stream} while the camera image is doubled
    this._watch = null           // the source check while the split is on
    this._nativeOn = null
    this._eyeScale = eyeScale    // 'fill' or a factor on the flat view's mapping
    this._eyeScaleNow = typeof eyeScale === 'number' ? eyeScale : 0.5   // the factor in use; 'fill' is computed from the video
    this._nativeRender = nativeRender
    this._scalingBefore = null   // the engine's hardware scaling level to put back
    this._lensCentre = 0.576     // lens centre as a fraction of a half; set from the metrics on enter
    this._wrappers = []          // the two clipping boxes around the copies
    this._videoHome = null       // {next, css} to put the passthrough video back
    this._onLayout = null
    this._lockedOrientation = false
    this._fullscreen = false
    this._parentObserver = null
    this._onReturn = null
  }

  get active() { return !!this._cam }

  /** @returns {Promise<boolean>} true when the split is on */
  async enter() {
    if (this._cam) return true
    const cam = this.getCamera?.()
    if (!cam) return false
    const B = this.B
    cam._setRigMode = (p) => B._SetVrRigMode(cam, p)
    const metrics = B.VRCameraMetrics.GetDefault()
    // No lens pre-distortion: the passthrough video, the ArUco outlines and
    // the DOM HUD are flat, and a barrel-warped scene can never lie on them
    // (27.11.2026). Cheap lenses then show a little pincushion — alignment wins.
    metrics.compensateDistortion = false
    this._lensCentre = 0.5 + (Number(metrics.lensCenterOffset) || 0.152) / 2
    cam.setCameraRigMode(B.Camera.RIG_MODE_VR, { vrCameraMetrics: metrics })
    this._eyeProjection(cam)
    this._followParent(cam)
    this._cam = cam
    // The host class first: it turns the AR view into the full screen, and the
    // video copies are laid out against that box (measured 327 px tall before).
    this.doc?.documentElement?.classList?.add(this.hostClass)
    // The canvas just grew (tab bar gone) without a window resize: the engine
    // kept rendering 900 × 327 into a 900 × 408 canvas (phone, 27.11.2026).
    try {
      const engine = cam.getEngine?.()
      if (engine && this._nativeRender && engine.setHardwareScalingLevel) {
        this._scalingBefore = engine.getHardwareScalingLevel()
        engine.setHardwareScalingLevel(1 / (globalThis.devicePixelRatio || 1))
      }
      engine?.resize?.()
    } catch {}
    this._splitCamera()
    this._watch = setInterval(() => this._checkSource(), 500)
    this._showOverlay()
    try { this.hud?.activate?.() } catch (e) { console.warn('[stereo] HUD:', e?.message || e) }
    await this._goLandscape()
    try { this.onEnter?.() } catch {}
    return true
  }

  exit() {
    const cam = this._cam
    if (!cam) return
    this._cam = null
    if (this._parentObserver) { try { cam.onAfterCheckInputsObservable?.remove(this._parentObserver) } catch {} this._parentObserver = null }
    try { this.hud?.deactivate?.() } catch {}
    try { cam.setCameraRigMode(this.B.Camera.RIG_MODE_NONE, {}) } catch {}
    clearInterval(this._watch); this._watch = null
    this._joinCamera()
    this._hideOverlay()
    this.doc?.documentElement?.classList?.remove(this.hostClass)
    try {
      const engine = cam.getEngine?.()
      if (engine && this._scalingBefore != null) { engine.setHardwareScalingLevel(this._scalingBefore); this._scalingBefore = null }
      engine?.resize?.()
    } catch {}
    this._leaveLandscape()
    try { this.onExit?.() } catch {}
  }

  /** @returns {Promise<boolean>} the state afterwards */
  async toggle() {
    if (this.active) { this.exit(); return false }
    return this.enter()
  }

  /** The vertical fov of one eye: the player camera's (matched to the video), scaled by the factor in use. */
  eyeFov(cam) { return 2 * Math.atan(Math.tan((cam.fov || 0.8) / 2) / this._eyeScaleNow) }

  // ── eye projections: the scene's handedness, the flat view's fov, the half's aspect ──
  // Babylon's VR rig projects every eye LEFT-handed with its own metrics' fov
  // and a fixed 0.8 aspect; here: the scene's handedness (right-handed scene →
  // the picture was turned by 180°), the camera's fov and the real half, then
  // the rig's lens-centre shift (vrHMatrix) as before.
  _eyeProjection(cam) {
    const rh = !!cam.getScene?.()?.useRightHandedSystem
    const B = this.B
    const toRef = rh ? B.Matrix.PerspectiveFovRHToRef : B.Matrix.PerspectiveFovLHToRef
    for (const rc of cam._rigCameras || []) {
      rc.getProjectionMatrix = () => {
        const p = rc._cameraRigParams
        const engine = rc.getEngine()
        const aspect = (engine.getRenderWidth?.() / 2) / engine.getRenderHeight?.() || p.vrMetrics.aspectRatio
        toRef.call(B.Matrix, this.eyeFov(cam), aspect, rc.minZ, rc.ignoreCameraMaxZ ? 0 : rc.maxZ, p.vrWorkMatrix, true, engine.isNDCHalfZRange)
        p.vrWorkMatrix.multiplyToRef(p.vrHMatrix, rc._projectionMatrix)
        return rc._projectionMatrix
      }
    }
  }

  // ── the eyes hang where the player camera hangs ──────────────────────────
  _followParent(cam) {
    const sync = () => {
      for (const rc of cam._rigCameras || []) if (rc.parent !== cam.parent) rc.parent = cam.parent
    }
    sync()
    this._parentObserver = cam.onAfterCheckInputsObservable?.add?.(sync) || null
  }

  // ── the camera image: the same picture once per eye, at the eye's lens centre ──
  /** What shows the camera image right now: the passthrough video, the SLAM canvas, or nothing. */
  _cameraSource() {
    const pt = this.passthrough
    if (pt?.enabled && pt.video) return { kind: 'video', el: pt.video }
    const slam = this.slam
    if (slam?.active && slam.canvas) return { kind: 'canvas', el: slam.canvas }
    return null
  }

  _checkSource() {
    const now = this._cameraSource()?.el || null
    if (now === (this._split?.el || null)) return
    this._joinCamera()
    this._splitCamera()
  }

  _splitCamera() {
    const d = this.doc
    const src = this._cameraSource()
    if (!src || !d?.createElement || !src.el.parentNode) return
    const container = src.el.parentNode
    const mkVideo = (cls) => {
      const r = d.createElement('video')
      r.className = cls
      r.autoplay = true
      r.muted = true
      r.playsInline = true
      r.setAttribute?.('playsinline', '')
      return r
    }
    const wrap = (side) => {
      const w = d.createElement('div')
      w.className = 'stereo-eye-video ' + side
      Object.assign(w.style, { position: 'absolute', top: '0', height: '100%', width: '50%', left: side === 'left' ? '0' : '50%',
        overflow: 'hidden', background: '#000', zIndex: src.el.style?.zIndex || '0' })
      return w
    }
    let left, stream
    if (src.kind === 'video') {
      left = src.el
      stream = left.srcObject
      this._videoHome = { next: left.nextSibling, css: typeof left.style.cssText === 'string' ? left.style.cssText : null }
    } else {
      stream = src.el.captureStream?.()
      if (!stream) return
      left = mkVideo('stereo-left-eye')
      left.srcObject = stream
    }
    const right = mkVideo('stereo-right-eye')
    right.srcObject = stream
    const wl = wrap('left'), wr = wrap('right')
    container.insertBefore(wl, src.el.nextSibling)
    container.insertBefore(wr, wl.nextSibling || null)
    wl.appendChild(left)
    wr.appendChild(right)
    this._wrappers = [wl, wr]
    this._split = { kind: src.kind, el: src.el, left, right, stream }
    for (const v of [left, right]) { try { v.play?.()?.catch?.(() => {}) } catch {} }
    this._layoutCamera()
    this._onLayout = () => this._layoutCamera()
    left.addEventListener?.('loadedmetadata', this._onLayout)
    globalThis.addEventListener?.('resize', this._onLayout)
  }

  /**
   * Both copies at the flat view's cover size times the factor, each with the
   * picture's centre on its eye's lens centre: the same mapping the eye
   * projection uses, so a point of the picture sits where the eye expects it.
   */
  _layoutCamera() {
    const s0 = this._split
    const box = this._wrappers[0]?.parentNode
    if (!s0 || !box) return
    const { left: v, right: r } = s0
    const vw = v.videoWidth || 0, vh = v.videoHeight || 0
    const cw = box.clientWidth || 0, ch = box.clientHeight || 0
    if (!vw || !vh || !cw || !ch) return
    const cover = Math.max(cw / vw, ch / vh)
    if (this._eyeScale === 'fill') this._eyeScaleNow = (ch / vh) / cover   // the half's full height, no bands
    else this._eyeScaleNow = this._eyeScale
    const s = cover * this._eyeScaleNow
    const W = vw * s, H = vh * s, half = cw / 2, top = (ch - H) / 2
    const place = (el, centre) => Object.assign(el.style, {
      position: 'absolute', width: W.toFixed(1) + 'px', height: H.toFixed(1) + 'px',
      left: (centre * half - W / 2).toFixed(1) + 'px', top: top.toFixed(1) + 'px', objectFit: 'fill', display: 'block', background: '#000'
    })
    place(v, this._lensCentre)
    place(r, 1 - this._lensCentre)
  }

  _joinCamera() {
    const s0 = this._split
    if (this._onLayout) {
      s0?.left?.removeEventListener?.('loadedmetadata', this._onLayout)
      globalThis.removeEventListener?.('resize', this._onLayout)
      this._onLayout = null
    }
    const [wl] = this._wrappers
    const container = wl?.parentNode
    if (s0?.kind === 'video' && container && this._videoHome) {
      const v = s0.left
      if (this._videoHome.css != null) v.style.cssText = this._videoHome.css
      else Object.assign(v.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', objectFit: 'cover' })
      container.insertBefore(v, this._videoHome.next || null)
    } else if (s0?.kind === 'canvas') {
      try { s0.left.srcObject = null } catch {}
      try { for (const t of s0.stream?.getTracks?.() || []) t.stop?.() } catch {}
    }
    if (s0?.right) { try { s0.right.srcObject = null } catch {} }
    for (const w of this._wrappers) w.remove?.()
    this._wrappers = []
    this._split = null
    this._videoHome = null
  }

  // ── the tap that ends it ─────────────────────────────────────────────────
  _showOverlay() {
    const d = this.doc
    if (!d?.createElement || !d.body) return
    const o = d.createElement('div')
    o.className = 'stereo-exit'
    o.setAttribute?.('role', 'button')
    // Once per eye — a line across the whole screen lands on the lens seam.
    for (const side of ['left', 'right']) {
      const eye = d.createElement('span')
      eye.className = 'stereo-exit-eye ' + side
      eye.textContent = 'Antippen beendet die Stereo-Ansicht'
      o.appendChild(eye)
    }
    o.addEventListener('click', () => this.exit())
    d.body.appendChild(o)
    this._overlay = o
    // The hint fades, the tap target stays (CSS .stereo-exit.quiet).
    this._hintTimer = setTimeout(() => o.classList?.add('quiet'), HINT_MS)
  }

  _hideOverlay() {
    clearTimeout(this._hintTimer)
    this._hintTimer = null
    this._overlay?.remove?.()
    this._overlay = null
  }

  // ── landscape: the app's plugin first, the web calls as fallback ─────────
  async _goLandscape() {
    try {
      const n = await this.native?.()
      if (n) { await n.enter(); this._nativeOn = n; this._watchReturn(); return }
    } catch (e) { console.warn('[stereo] natives Querformat:', e?.message || e) }
    const root = this.doc?.documentElement
    try {
      if (root?.requestFullscreen && !this.doc.fullscreenElement) { await root.requestFullscreen(); this._fullscreen = true }
    } catch {}
    try { await globalThis.screen?.orientation?.lock?.('landscape'); this._lockedOrientation = true } catch {}
  }

  /**
   * The activity's orientation request was seen reset while the split was on
   * (back from another app, 26.11.2026). When the page becomes visible again
   * or the screen turns portrait, the plugin is asked again.
   */
  _watchReturn() {
    const d = this.doc
    if (!d?.addEventListener || this._onReturn) return
    this._onReturn = () => {
      if (!this._nativeOn) return
      if (d.visibilityState && d.visibilityState !== 'visible') return
      try { this._nativeOn.enter()?.catch?.(() => {}) } catch {}
    }
    d.addEventListener('visibilitychange', this._onReturn)
    globalThis.screen?.orientation?.addEventListener?.('change', this._onReturn)
  }

  _unwatchReturn() {
    if (!this._onReturn) return
    this.doc?.removeEventListener?.('visibilitychange', this._onReturn)
    globalThis.screen?.orientation?.removeEventListener?.('change', this._onReturn)
    this._onReturn = null
  }

  _leaveLandscape() {
    this._unwatchReturn()
    if (this._nativeOn) { try { this._nativeOn.exit()?.catch?.(() => {}) } catch {} this._nativeOn = null }
    if (this._lockedOrientation) { try { globalThis.screen?.orientation?.unlock?.() } catch {} this._lockedOrientation = false }
    if (this._fullscreen) { try { this.doc?.exitFullscreen?.()?.catch?.(() => {}) } catch {} this._fullscreen = false }
  }
}
