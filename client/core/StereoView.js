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
   *          onEnter?: () => void, onExit?: () => void, doc?: Document, hostClass?: string}} o
   *   getCamera   the camera to split (the player camera; null → nothing happens)
   *   passthrough ArPassthrough (its <video> is doubled while the split is on)
   *   hud         StereoHud (reticle, title card, gaze-chosen actions); may be set later
   *   native      resolves the Stereo plugin in the app, null elsewhere
   */
  constructor({ B, getCamera, passthrough = null, hud = null, native = defaultNative, onEnter = null, onExit = null,
                doc = globalThis.document, hostClass = 'stereo-on' }) {
    this.B = B
    this.getCamera = getCamera
    this.passthrough = passthrough
    this.hud = hud
    this.native = native
    this.onEnter = onEnter
    this.onExit = onExit
    this.doc = doc
    this.hostClass = hostClass
    this._cam = null
    this._overlay = null
    this._hintTimer = null
    this._rightEye = null
    this._nativeOn = null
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
    cam.setCameraRigMode(B.Camera.RIG_MODE_VR, { vrCameraMetrics: metrics })
    this._fixHandedness(cam)
    this._followParent(cam)
    this._cam = cam
    this._splitPassthrough()
    this._showOverlay()
    this.doc?.documentElement?.classList?.add(this.hostClass)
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
    this._joinPassthrough()
    this._hideOverlay()
    this.doc?.documentElement?.classList?.remove(this.hostClass)
    this._leaveLandscape()
    try { this.onExit?.() } catch {}
  }

  /** @returns {Promise<boolean>} the state afterwards */
  async toggle() {
    if (this.active) { this.exit(); return false }
    return this.enter()
  }

  // ── right-handed scene → right-handed eye projections ────────────────────
  _fixHandedness(cam) {
    const scene = cam.getScene?.()
    if (!scene?.useRightHandedSystem) return
    const B = this.B
    for (const rc of cam._rigCameras || []) {
      rc.getProjectionMatrix = () => {
        const p = rc._cameraRigParams
        B.Matrix.PerspectiveFovRHToRef(p.vrMetrics.aspectRatioFov, p.vrMetrics.aspectRatio, rc.minZ,
          rc.ignoreCameraMaxZ ? 0 : rc.maxZ, p.vrWorkMatrix, true, rc.getEngine().isNDCHalfZRange)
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

  // ── passthrough: the same stream in both halves ──────────────────────────
  _splitPassthrough() {
    const v = this.passthrough?.video
    if (!v || !this.passthrough?.enabled || !this.doc?.createElement) return
    v.style.width = '50%'
    const r = this.doc.createElement('video')
    r.className = 'stereo-right-eye'
    r.autoplay = true
    r.muted = true
    r.playsInline = true
    r.setAttribute?.('playsinline', '')
    r.srcObject = v.srcObject
    Object.assign(r.style, {
      position: 'absolute', top: '0', left: '50%', width: '50%', height: '100%',
      objectFit: 'cover', background: '#000', display: 'block', zIndex: v.style.zIndex || '0'
    })
    v.parentNode?.insertBefore?.(r, v.nextSibling)
    try { r.play?.()?.catch?.(() => {}) } catch {}
    this._rightEye = r
  }

  _joinPassthrough() {
    const v = this.passthrough?.video
    if (v) v.style.width = '100%'
    this._rightEye?.remove?.()
    this._rightEye = null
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
