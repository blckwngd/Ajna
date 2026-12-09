// WorldTracker — visuelles Tracking (8th Wall SLAM) für den Nah-Interaktions-Modus.
//
// Zweck (siehe docs/visual-tracking.md, Spike bestanden): Steht der Spieler nah
// vor einem geo-verankerten Objekt, driftet/schwimmt es, weil GPS Sub-Meter-
// Bewegung nicht sieht und der Kompass jittert. SLAM liefert eine ruhige,
// parallaxen-korrekte Kamera-Pose im Nahbereich. Absolute Position/Meter kommen
// weiter aus GPS/UWB — SLAM taugt NICHT als metrischer Odometer (Spike-Befund).
//
// Architektur (im PoC bewiesen, coexist.html: >45 fps beide Kontexte):
//   • 8th Wall bekommt eine EIGENE Canvas HINTER der App-Babylon-Canvas und
//     zeichnet dort das Kamerabild (GlTextureRenderer) + rechnet SLAM (XrController).
//   • Die App-Szene rendert transparent darüber (wie ArPassthrough).
//   • Dieses Modul liefert nur die rohe Pose (`reality`); die Abbildung auf die
//     rechtshändige App-Kamera macht der Aufrufer (main.js), inkl. Nord-Alignment.
//
// 8th Wall kann KEINEN externen Kamera-Stream übernehmen (im Binary verifiziert) →
// es hält die Kamera selbst. Deshalb Hand-off: ArPassthrough AUS, solange dieser
// Tracker läuft (nur einer darf getUserMedia halten).
//
// Sensor-Voraussetzung: echte IMU-Daten (devicemotion/deviceorientation). Der
// Android-System-WebView und stock Chrome liefern sie; Brave/Firefox blockieren.

const ENGINE_URL = '/poc/slam/engine/xr.js'   // self-hosted; Chunk xr-slam.js liegt daneben

let _enginePromise = null
// xr.js einmal laden (Framework-Loader), auf window.XR8 warten, SLAM-Chunk nachziehen.
function loadEngine() {
  if (_enginePromise) return _enginePromise
  _enginePromise = new Promise((resolve, reject) => {
    const onReady = async () => {
      try {
        // XR8 wird ASYNC gesetzt; kurz pollen, dann SLAM-Chunk laden (setzt XrController).
        for (let i = 0; i < 120 && typeof window.XR8 === 'undefined'; i++) await new Promise(r => setTimeout(r, 50))
        if (typeof window.XR8 === 'undefined') return reject(new Error('XR8 nie definiert'))
        if (!window.XR8.XrController) await window.XR8.loadChunk('slam')
        if (!window.XR8.XrController || !window.XR8.GlTextureRenderer) return reject(new Error('Engine-Module fehlen'))
        resolve(window.XR8)
      } catch (e) { reject(e) }
    }
    if (typeof window.XR8 !== 'undefined') { onReady(); return }
    window.addEventListener('XRloaded', onReady, { once: true })
    window.addEventListener('xrloaded', onReady, { once: true })
    const s = document.createElement('script')
    s.src = ENGINE_URL
    s.crossOrigin = 'anonymous'
    s.onerror = () => reject(new Error('Engine-Script konnte nicht geladen werden: ' + ENGINE_URL))
    document.head.appendChild(s)   // Muster wie MobileShell._ensureAr()
  })
  return _enginePromise
}

import { chosenCameraId } from './ArPassthrough.js'

export class WorldTracker {
  /** @param {{scene:object, appCanvas:HTMLCanvasElement, skybox?:object, dpr?:number}} opts */
  constructor({ scene, appCanvas, skybox, dpr }) {
    this.scene = scene
    this.appCanvas = appCanvas
    this.skybox = skybox || null
    // Auflösung der Kamera-Canvas: großer GPU-Hebel (Fill-Rate). 1.5 ist auf
    // Handys kaum sichtbar schlechter als 2.0, spart aber ~44 % Pixel.
    this.dpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1.5
    this._active = false
    this._starting = false
    this.generation = 0       // zählt Starts — Konsumenten (MarkerTracking) re-registrieren danach
    this._reality = null      // letzte rohe Pose {position, rotation, intrinsics, trackingStatus}
    this._canvas = null       // 8th-Wall-Kamera-Canvas
    this._origClear = null
    this._onResize = () => this._size()
  }

  get active() { return this._active }
  /** Label of the camera the engine opened (its calibration key), or null. */
  get cameraLabel() { return this._cameraLabel || null }
  /** The engine's camera canvas while running (fallback frame source for the ArUco detector). */
  get canvas() { return this._canvas }
  /** Latest grayscale camera frame from the engine's own pipeline
   *  ({ pixels: Uint8Array, rows, cols, rowBytes, seq }) — the cheap way to
   *  feed the ArUco detector while the engine holds the camera. Reading the
   *  WebGL canvas back instead cost the engine every frame (WebGL readback
   *  warnings, 14 fps measured). */
  get pixels() { return this._pixels || null }
  /** Rohe SLAM-Pose des letzten Frames (oder null). Abbildung macht der Aufrufer. */
  get reality() { return this._reality }
  get trackingStatus() { return this._reality?.trackingStatus || null }

  /** Erkannte Bild-Marker (Image Targets) des letzten Frames: [{name, position,
   *  rotation, scale, …}]. Leer, bis Targets via configureImageTargets() registriert
   *  UND im Bild sind. Liefert die EXAKTE 6DoF-Pose des Markers → Basis für den
   *  metrischen Snap (Marker/UWB > GPS), siehe docs/realworld-remote.md. */
  get detectedImages() { return (this._reality && this._reality.detectedImages) || null }

  /** Bild-Marker registrieren. OSS-Build-API (aus dem Binary verifiziert):
   *  configure({ imageTargetData: [{ name, imagePath, type: 'PLANAR',
   *  physicalWidthInMeters, moveable }] }) — NICHT `imageTargets` (No-Op, nur
   *  Deprecation-Warnung). Die Engine lädt die Bilder zur Laufzeit selbst. */
  configureImageTargets(targets) {
    try { window.XR8 && window.XR8.XrController && window.XR8.XrController.configure({ imageTargetData: targets }) }
    catch (e) { console.warn('[worldtracker] configureImageTargets:', e && e.message) }
  }

  _size() {
    if (!this._canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, this.dpr)
    const w = Math.round(window.innerWidth * dpr), h = Math.round(window.innerHeight * dpr)
    if (this._canvas.width !== w || this._canvas.height !== h) { this._canvas.width = w; this._canvas.height = h }
  }

  // 8th-Wall-Canvas HINTER die App-Canvas hängen (analog ArPassthrough._ensureVideo).
  _ensureCanvas() {
    if (this._canvas) return this._canvas
    const c = document.createElement('canvas')
    c.id = 'slam-camerafeed'
    Object.assign(c.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', zIndex: '0' })
    const parent = this.appCanvas?.parentElement || document.body
    if (this.appCanvas && this.appCanvas.parentElement === parent) {
      parent.insertBefore(c, this.appCanvas)               // DOM-Reihenfolge VOR der App-Canvas
      if (getComputedStyle(this.appCanvas).position === 'static') this.appCanvas.style.position = 'relative'
      this.appCanvas.style.zIndex = '1'                    // transparente 3D-Szene darüber
    } else {
      parent.appendChild(c)
    }
    this._canvas = c
    this._size()
    return c
  }

  /**
   * Startet Kamera + Engine. Löst KEINEN getUserMedia-Konflikt selbst — der
   * Aufrufer muss ArPassthrough vorher deaktiviert haben.
   * @param {{worldTracking?:boolean}} [opts]  worldTracking:false = VIO/SLAM AUS
   *   (offizieller Image-Target-only-Modus) — Kamerabild + Marker-Erkennung
   *   laufen weiter, aber ohne die teure Visual-Inertial-Odometrie. Für
   *   Lastdiagnose und sensorlose Browser (Brave).
   * @returns {Promise<void>}
   */
  async start({ worldTracking = true, pixelArray = false } = {}) {
    if (this._active || this._starting) return
    this._starting = true
    this.worldTracking = worldTracking   // für Konsumenten: läuft die VIO mit?
    try {
      const XR8 = await loadEngine()
      const canvas = this._ensureCanvas()
      // Szene transparent + Skybox aus, damit das Kamerabild durchscheint.
      const cc = this.scene.clearColor
      this._origClear = cc ? { r: cc.r, g: cc.g, b: cc.b, a: cc.a } : null
      this.skybox?.setEnabled?.(false)
      this.scene.clearColor?.set?.(0, 0, 0, 0)

      // RH-Szene → leftHandedAxes:false. responsive (relatives Tracking gut; Metrik
      // ist nicht SLAMs Job hier). disableWorldTracking nur PRE-run setzbar.
      const cfg = { leftHandedAxes: false, scale: 'responsive' }
      if (!worldTracking) cfg.disableWorldTracking = true
      XR8.XrController.configure(cfg)
      const modules = [
        XR8.GlTextureRenderer.pipelineModule(),   // Kamerabild → slam-camerafeed
        XR8.XrController.pipelineModule(),         // SLAM
      ]
      // Graustufenbild je Frame für den ArUco-Detektor (lange Kante 640) — OPT-IN:
      // am Fairphone 5 kostete die synchrone Auslese des Moduls die Engine rund
      // 6 fps (13 → 7), der Rückfall über captureStream der Canvas dagegen fast
      // nichts (0,1 fps gemessen, 20.11.). Einschalten: ajnaArucoCfg.enginePixels.
      try { if (pixelArray && XR8.CameraPixelArray?.pipelineModule) modules.push(XR8.CameraPixelArray.pipelineModule({ luminance: true, maxDimension: 640 })) }
      catch (e) { console.warn('[worldtracker] CameraPixelArray:', e?.message || e) }
      this._pixSeq = 0
      XR8.addCameraPipelineModules([
        ...modules,
        {
          name: 'ajna-worldtracker-pose',
          // Kamera-Projektion setzen → reality.intrinsics wird gültig befüllt. Erst
          // damit kann main.js die App-Kamera-Projektion EXAKT aufs Kamerabild
          // freezen (FOV + Hauptpunkt + Aspekt). Ohne das: ferne Objekte driften
          // beim Drehen gegen den Hintergrund (FOV-Mismatch).
          onStart: () => {
            try {
              XR8.XrController.updateCameraProjectionMatrix({
                cam: { pixelRectWidth: canvas.width, pixelRectHeight: canvas.height, nearClipPlane: 0.01, farClipPlane: 200000 },
              })
            } catch {}
          },
          onUpdate: ({ processCpuResult, processGpuResult }) => {
            const r = processCpuResult && processCpuResult.reality
            if (r && r.position && r.rotation) this._reality = r
            // Dieser Engine-Build legt das Graubild unter processGpuResult ab (am
            // Gerät nachgesehen: rows 480, cols 640, pixels Uint8Array), nicht unter
            // processCpuResult wie dokumentiert — beide Stellen prüfen.
            const px = (processCpuResult && processCpuResult.camerapixelarray) || (processGpuResult && processGpuResult.camerapixelarray)
            if (px && px.pixels) this._pixels = { pixels: px.pixels, rows: px.rows, cols: px.cols, rowBytes: px.rowBytes || px.cols, seq: ++this._pixSeq }
          },
        },
      ])
      window.addEventListener('resize', this._onResize)
      window.addEventListener('orientationchange', this._onResize)
      await this._pinCamera()
      XR8.run({ canvas })
      this._active = true
      this.generation++
    } catch (err) {
      this._unpinCamera()
      throw err
    } finally {
      this._starting = false
    }
  }

  /**
   * Make the engine open the camera the settings chose. 8th Wall has no option
   * for it: its own device pick runs only on Samsung/Huawei/ASUS, elsewhere
   * `facingMode: environment` decides — the ultra-wide on the Fairphone 5, half
   * the tag range of the main camera (09.12.2026). So while the engine runs,
   * getUserMedia gets the deviceId added when the caller asked for a back camera
   * without one; if that camera cannot be opened, the engine's own request goes
   * through. The label of what opened is kept as the calibration key.
   */
  async _pinCamera() {
    this._cameraLabel = null
    if (this._gumOrig) return
    let id = null
    try { id = await chosenCameraId() } catch {}
    const md = navigator.mediaDevices
    if (!md?.getUserMedia) return
    const orig = md.getUserMedia.bind(md)
    this._gumOrig = orig
    md.getUserMedia = async (c) => {
      const v = c?.video
      const pin = id && v && typeof v === 'object' && !v.deviceId && !/user|front/i.test(JSON.stringify(v.facingMode || ''))
      let s
      if (pin) {
        try { s = await orig({ ...c, video: { ...v, deviceId: { exact: id } } }) }
        catch (err) { console.warn('[slam] gewählte Kamera nicht zu öffnen, Engine wählt:', err?.message || err); s = await orig(c) }
      } else s = await orig(c)
      try { this._cameraLabel = s?.getVideoTracks?.()[0]?.label || this._cameraLabel } catch {}
      return s
    }
  }
  _unpinCamera() {
    if (this._gumOrig) { try { navigator.mediaDevices.getUserMedia = this._gumOrig } catch {} this._gumOrig = null }
  }

  /** Stoppt SLAM, gibt die Kamera frei, stellt Szene/Skybox wieder her. */
  stop() {
    if (!this._active) return
    try { window.XR8?.stop?.() } catch {}
    this._unpinCamera()
    this._cameraLabel = null
    try { window.XR8?.clearCameraPipelineModules?.() } catch {}
    window.removeEventListener('resize', this._onResize)
    window.removeEventListener('orientationchange', this._onResize)
    if (this._canvas) { this._canvas.remove(); this._canvas = null }
    this.skybox?.setEnabled?.(true)
    if (this._origClear) this.scene.clearColor?.set?.(this._origClear.r, this._origClear.g, this._origClear.b, this._origClear.a)
    this._reality = null
    this._pixels = null
    this._active = false
  }
}
