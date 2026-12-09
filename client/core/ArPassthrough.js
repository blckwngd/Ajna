// Schaltet die AR-Ansicht zwischen echtem AR und XR um.
//
//   • Echtes AR: die Geräte-Kamera läuft als Passthrough in einem <video>
//     HINTER dem Babylon-Canvas. Die Szene rendert mit transparentem
//     clearColor (Alpha 0) und ausgeblendeter Skybox, sodass die Kamera
//     durchscheint. 3D-Inhalte (Gebäude, Pfade, Objekte) bleiben sichtbar.
//   • XR: Kamera aus, Skybox an (bisheriges Verhalten).
//
// Der Zustand wird in localStorage gemerkt (über AR-/Map-Seiten hinweg). Kein
// BABYLON-Import nötig — wir mutieren nur scene.clearColor (Color4.set).

const STORAGE_KEY = 'ajna_ar_passthrough'

// Rückkamera bevorzugt (ideal, damit ein Gerät ohne Rückkamera trotzdem die
// Frontkamera liefert statt zu scheitern). Geteilt von enable() und resume().
// 1280×720 gewünscht: der ArUco-Worker verfolgt Tags im Ausschnitt des vollen
// Kamerabilds — mit 480×640 (Chrome-Vorgabe) reichte ein 38-mm-Tag 0,9 m, mit
// 1280 etwa das Doppelte. Das Vollbild wird für die Suche ohnehin auf 640 skaliert.
// 1920×1080 gewünscht (Browser nimmt den nächstgelegenen Modus): mit nur EINER
// Rückkamera und ihrem weiten Sichtfeld ist die Auflösung der einzige Hebel für
// die Reichweite der Tags — das Vollbild wird für die Suche ohnehin auf 640
// skaliert, nur der Ausschnitt um den Tag nutzt die vollen Pixel.
const CAMERA_CONSTRAINTS = { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }
// Gewählte Kamera (Einstellungen → AR-Ansicht → Kamera). Ohne Wahl nimmt der
// Browser irgendeine Rückkamera — auf dem Fairphone 5 war das die Ultraweitwinkel
// (105° über die lange Kante), die einem 38-mm-Tag schon bei 0,7 m die Pixel nimmt.
export const CAMERA_ID_KEY = 'ajna.ar.camera_id'
/**
 * The back camera to use when nobody chose one: Android numbers its cameras and
 * 0 is the primary back camera (Camera2 convention; measured on the Fairphone 5
 * with `dumpsys media.camera`: "camera 0, facing back" is the 5.56 mm main lens,
 * "camera 2, facing back" the 2.19 mm ultra-wide — and with `facingMode` alone
 * Chrome took the ultra-wide). Labels exist only after a camera permission;
 * without them, or without a numbered back camera, null → facingMode decides.
 * @param {Array<{kind:string, deviceId:string, label?:string}>} devices
 * @returns {{id:string, label:string, n:number}|null}
 */
export function pickDefaultCamera(devices) {
  let best = null
  for (const d of devices || []) {
    if (d.kind !== 'videoinput' || !/back|rear|environment|rück/i.test(d.label || '')) continue
    const m = /camera\s*(\d+)/i.exec(d.label)
    if (!m) continue
    const n = +m[1]
    if (!best || n < best.n) best = { id: d.deviceId, label: d.label, n }
  }
  return best
}
/**
 * The device list WITH labels. Chromium names the cameras only after the page
 * has used a camera permission — on the first start the list is nameless, the
 * default pick finds nothing and `facingMode` alone takes the ultra-wide (seen
 * on the Fairphone 5, 09.12.2026). Then open any back camera once, small, stop
 * it and ask again (the 8th Wall engine does the same).
 */
export async function enumerateLabelled() {
  const md = navigator.mediaDevices
  let devs = await md.enumerateDevices()
  const cams = devs.filter(d => d.kind === 'videoinput')
  if (!cams.length || cams.some(d => d.label)) return devs
  let probe = null
  try { probe = await md.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 320 } }, audio: false }) } catch { return devs }
  try { devs = await md.enumerateDevices() } finally { try { probe.getTracks().forEach(t => t.stop()) } catch {} }
  return devs
}
/** The camera to use: the one chosen in the settings, else the default back
 *  camera (pickDefaultCamera) — a deviceId, or null when nothing is known. The
 *  passthrough and the SLAM engine (WorldTracker) ask here, so both run the
 *  same camera. */
export async function chosenCameraId() {
  // The setting holds the camera's LABEL ("camera 0, facing back"): deviceIds
  // change between app starts in the WebView (seen 09.12.2026 — a stored id
  // matched nothing, exact → OverconstrainedError, and facingMode took the
  // ultra-wide again). Older entries with an id still match while it lasts.
  let want = null
  try { want = localStorage.getItem(CAMERA_ID_KEY) || null } catch {}
  let devs = []
  try { devs = await enumerateLabelled() } catch {}
  const cams = devs.filter(d => d.kind === 'videoinput')
  const hit = want ? cams.find(d => d.label === want || d.deviceId === want) : null
  return hit?.deviceId || pickDefaultCamera(devs)?.id || null
}
export async function cameraConstraints() {
  const id = await chosenCameraId()
  if (!id) return CAMERA_CONSTRAINTS
  return { video: { deviceId: { exact: id }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }
}
/** Rückkameras mit Beschriftung (Labels gibt es erst nach einer Kamerafreigabe). */
export async function listCameras() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices()
    return devs.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Kamera ${i + 1}` }))
      .filter(d => !/front|user|vorder/i.test(d.label))
  } catch { return [] }
}

export class ArPassthrough {
  /** @param {{scene:object, skybox?:object, canvas?:HTMLCanvasElement}} opts */
  constructor({ scene, skybox, canvas }) {
    this.scene = scene
    this.skybox = skybox || null
    this.canvas = canvas || null
    this._enabled = false
    this._stream = null
    this._video = null
    this._gen = 0   // bumped by disable(): a stream that arrives for an older enable() is dropped
    // Ursprüngliche Hintergrundfarbe sichern, um XR sauber wiederherzustellen.
    const c = scene.clearColor
    this._origClear = c ? { r: c.r, g: c.g, b: c.b, a: c.a } : null
  }

  /** Persistierter Wunschzustand (für die initiale Toggle-Stellung). */
  static isPersistedOn() {
    try { return localStorage.getItem(STORAGE_KEY) === '1' } catch { return false }
  }

  get enabled() { return this._enabled }
  /** Das <video>-Element (für FOV-Kalibrierung: videoWidth/Height). */
  get video() { return this._video }
  /** The camera stream while enabled (second consumers such as the ArUco worker attach a track processor). */
  get stream() { return this._stream }

  _ensureVideo() {
    if (this._video) return this._video
    const v = document.createElement('video')
    v.id = 'ar-passthrough-video'
    v.autoplay = true
    v.muted = true
    v.playsInline = true
    v.setAttribute('playsinline', '')   // iOS-Inline statt Vollbild
    // position:absolute (NICHT fixed) + Einhängen in den Canvas-Container, damit
    // das Video genau hinter dem AR-Canvas liegt und mit ihm versteckt wird,
    // wenn der AR-Tab (.shell-view) inaktiv/display:none ist. DOM-Reihenfolge
    // VOR dem Canvas → der (transparente) Canvas rendert darüber, das Editor-UI
    // (höherer z-index) bleibt oben.
    Object.assign(v.style, {
      position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
      objectFit: 'cover', background: '#000', display: 'none', zIndex: '0'
    })
    const parent = this.canvas?.parentElement || document.body
    if (this.canvas && this.canvas.parentElement === parent) {
      parent.insertBefore(v, this.canvas)
      // Der Canvas MUSS über dem Video liegen, sonst verdeckt das (positionierte)
      // Video die transparent gerenderten 3D-Objekte. Ein statischer Canvas wird
      // von einem positionierten Geschwister immer überzeichnet → Canvas selbst
      // positionieren + höheren z-index geben. (Editor-#ui hat z-index 10, bleibt
      // oben.)
      if (getComputedStyle(this.canvas).position === 'static') {
        this.canvas.style.position = 'relative'
      }
      this.canvas.style.zIndex = '1'
    } else {
      parent.appendChild(v)
    }
    this._video = v
    return v
  }

  /** The running camera's key for a per-camera calibration (track label), or null. */
  get cameraLabel() { try { return this._stream?.getVideoTracks?.()[0]?.label || null } catch { return null } }

  /** @param {boolean} on */
  async setEnabled(on) { return on ? this.enable() : this.disable() }
  async toggle() { return this.setEnabled(!this._enabled) }

  async enable() {
    if (this._enabled) return
    // The camera takes a while to open; a disable() meanwhile (the range switch
    // starting SLAM right after the AR tab opened) must win, else two cameras run
    // side by side — seen on the Fairphone 5 (09.12.2026).
    const gen = ++this._gen
    const video = this._ensureVideo()
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia(await cameraConstraints())
    } catch (err) {
      // Gewählte Kamera weg (anderes Gerät, Browserwechsel)? Dann die Vorgabe.
      try { stream = await navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS) }
      catch (err2) {
        console.warn('[ar] Kamera-Zugriff fehlgeschlagen:', err2?.message || err2)
        throw new Error('Kamera nicht verfügbar (Berechtigung erteilt?)')
      }
    }
    if (gen !== this._gen) { stream.getTracks().forEach(t => { try { t.stop() } catch {} }); return }
    this._stream = stream
    try { const t = this._stream.getVideoTracks()[0]; console.log('[ar] Kamera:', t?.label, t?.getSettings?.()) } catch {}
    video.srcObject = this._stream
    video.style.display = 'block'
    try { await video.play() } catch {}
    if (this.skybox) this.skybox.setEnabled(false)
    this.scene.clearColor?.set?.(0, 0, 0, 0)   // transparent → Kamera scheint durch
    this._enabled = true
    this._persist(true)
  }

  disable() {
    this._gen++
    if (this._stream) {
      this._stream.getTracks().forEach(t => { try { t.stop() } catch {} })
      this._stream = null
    }
    if (this._video) { this._video.srcObject = null; this._video.style.display = 'none' }
    if (this.skybox) this.skybox.setEnabled(true)
    const o = this._origClear
    if (o) this.scene.clearColor?.set?.(o.r, o.g, o.b, o.a)
    this._enabled = false
    this._persist(false)
  }

  /**
   * Kamerabild wieder anwerfen, nachdem der AR-Tab versteckt war oder die App
   * im Hintergrund lag. Zwei Fälle:
   *   • Tab-Wechsel: der Stream lebt noch, aber das <video> wurde pausiert
   *     (Browser stoppt Wiedergabe in einem display:none-Subtree) → play().
   *   • App minimiert/wieder geöffnet: Android gibt die Kamera frei, der Track
   *     ENDET (stream.active=false / readyState='ended') → play() bringt nichts,
   *     der Stream muss frisch geholt werden.
   * No-op, wenn AR-Passthrough nicht aktiv ist. Reentrancy-geschützt, damit ein
   * gleichzeitiges arResume + visibilitychange nicht zwei getUserMedia auslöst.
   */
  /** Kamera wechseln (Einstellungen): Stream neu holen, wenn gerade aktiv. */
  async switchCamera() {
    if (!this._enabled) return
    this.disable()
    await this.enable()
  }

  async resume() {
    if (!this._enabled || !this._video || this._resuming) return
    this._resuming = true
    try {
      const track = this._stream?.getVideoTracks?.()[0]
      const dead = !this._stream || !this._stream.active || !track || track.readyState === 'ended'
      if (dead) {
        try { this._stream?.getTracks().forEach(t => { try { t.stop() } catch {} }) } catch {}
        this._stream = null
        try {
          this._stream = await navigator.mediaDevices.getUserMedia(await cameraConstraints())
          this._video.srcObject = this._stream
        } catch (err) {
          console.warn('[ar] Kamera-Reaktivierung fehlgeschlagen:', err?.message || err)
          return
        }
      }
      try { await this._video.play() } catch {}
    } finally {
      this._resuming = false
    }
  }

  _persist(on) {
    try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0') } catch {}
  }
}
