// StereoHud — the flat AR view's overlays, done inside the scene for the stereo
// split (StereoView). The DOM card, the quick actions at the right edge and
// the reticle sit on one screen half and cannot be read through a headset;
// here they are meshes before the camera, drawn for both eyes:
//   • a reticle per eye — two DOM circles over the canvas at each eye's
//     optical centre (projected once through the rig's eye matrices), with a
//     dot that grows while the gaze dwells; a mesh reticle was never seen on
//     the phone (26.11.2026), and a 2D mark needs no depth, blending or group
//   • a title card for the object under gaze (emoji, type, name)
//   • the InWorldActionMenu with the same actions as the context menu —
//     chosen by looking at a button for `dwellMs` (there is no touch in a
//     headset; the only tap is the exit)
//
// The reticle rides along before the active camera (the rig's parent); card
// and menu hang at the OBJECT — card above its bounds, buttons below, both
// scaled with the distance so they keep the angular size of a 0.7 m HUD. So
// they stay put when the head turns (a menu that follows the head can never
// be looked at) and move with the object when the player's position jumps
// (GPS, marker snap) — a world-locked copy was left metres behind.
//
// Card, menu and dwell run in the camera's onAfterCheckInputsObservable, i.e.
// AFTER the compass hook in main.js rewrote the rotation for this frame
// (registered later, it runs later). The reticles run in the scene's
// onBeforeRenderObservable instead: the rig (eye) cameras are only moved in
// _updateRigCameras, which Babylon calls AFTER onAfterCheckInputs — projected
// there, the eyes were a frame old while the forward ray was current, and the
// rings swam with every head movement (measured 26.11.2026).
//
// Looking down to a button takes the object out of the gaze loop's pick, so
// a lost focus is held for HOLD_MS (and for as long as the gaze rests on a
// button) before card and menu go. The gaze loop in main.js keeps picking
// the object through the rig's parent camera and hands the live record in
// through focus(); after a triggered action the menu stays away until the
// gaze moves to another object — otherwise the same button would fire again
// every dwell.

import * as GUI from "babylonjs-gui"
import { emojiOf } from './Appearance.js'
import { TYPE_LABEL } from './SpawnHere.js'

const FORWARD_DIST = 0.7     // reticle distance; also the reference distance of the layout
const TITLE_RAISE = 0.12     // card above the object's top, at FORWARD_DIST (scaled with distance)
const MENU_DROP = 0.1        // buttons below the object's bottom, at FORWARD_DIST (scaled)
const MIN_SCALE = 0.5        // objects closer than 0.35 m do not shrink the HUD further
const GAZE_RAY_M = 500       // the buttons sit at the object, which may be far
const TITLE_W = 0.46, TITLE_H = 0.12
const REPLY_W = 0.5, REPLY_H = 0.22
const REPLY_DROP = 0.3         // reply card below the buttons, at FORWARD_DIST (scaled)
export const REPLY_MS = 7000
const MAX_ACTIONS = 3
export const DWELL_MS = 1200
export const HOLD_MS = 2500      // focus survives this long without the object under gaze

export class StereoHud {
  /**
   * @param {{B: object, scene: object, menu: object, getActions: (rec: object) => Array<{key: string, label?: string}>,
   *          onAction: (rec: object, key: string) => void, dwellMs?: number}} o
   *   menu  InWorldActionMenu (show/hide/indexOfKey/focusButton/triggerFocused)
   */
  constructor({ B, scene, menu, getActions, onAction, dwellMs = DWELL_MS }) {
    this.B = B
    this.scene = scene
    this.menu = menu
    this.getActions = getActions
    this.onAction = onAction
    this.dwellMs = dwellMs
    this._active = false
    this._observer = null
    this._observerCam = null
    this._go = null
    this._eyes = null        // DOM: container with one circle per eye
    this._eyeObserver = null
    this._eyeDots = []
    this._eyePos = null      // last written centres, as fractions of the canvas
    this._title = null
    this._titleHead = null
    this._titleName = null
    this._sig = null
    this._record = null
    this._dwellKey = null
    this._dwellSince = 0
    this._dwellFired = false
    this._lostAt = null
  }

  get active() { return this._active }

  activate() {
    if (this._active) return
    this._active = true
    this._ensureMeshes()
    this._showEyes()
    this.menu.followCamera = false
    const cam = this.scene.activeCamera
    this._observerCam = cam
    this._observer = cam.onAfterCheckInputsObservable.add(() => this._tick(cam))
    this._eyeObserver = this.scene.onBeforeRenderObservable.add(() => this._placeEyes(cam))
  }

  deactivate() {
    if (!this._active) return
    this._active = false
    if (this._observer) { this._observerCam?.onAfterCheckInputsObservable.remove(this._observer); this._observer = null; this._observerCam = null }
    if (this._eyeObserver) { this.scene.onBeforeRenderObservable.remove(this._eyeObserver); this._eyeObserver = null }
    this._go = null
    this._hideEyes()
    this._title?.setEnabled(false)
    this._reply?.setEnabled(false)
    clearTimeout(this._replyTimer)
    this.menu.hide()
    this.menu.followCamera = true
    this._sig = null
    this._record = null
    this._lostAt = null
    this._resetDwell()
  }

  /**
   * From the gaze loop: the live record under gaze (or null) and its GameObject.
   * Safe per frame — a signature (id, call status, action keys) skips rebuilds.
   */
  focus(record, go, now = performance.now()) {
    if (!this._active) return
    if (!record) {
      if (!this._sig) return
      // Lost — but the gaze may just be on its way to a button: hold.
      if (this._lostAt == null) this._lostAt = now
      if (this._dwellKey) this._lostAt = now
      if (now - this._lostAt < HOLD_MS) return
      this._clearFocus()
      return
    }
    this._lostAt = null
    const actions = (this.getActions?.(record) || []).slice(0, MAX_ACTIONS)
    const sig = `${record.id}:${record.state?.call?.status || ''}:${actions.map(a => a.key).join(',')}`
    this._record = record
    this._go = go || this._go
    if (sig === this._sig) return
    this._sig = sig
    this._renderTitle(record)
    this._resetDwell()
    if (actions.length && go) this.menu.show(go, record.name || record.id, actions, key => this.onAction?.(record, key))
    else this.menu.hide()
    this._place(this.scene.activeCamera)
  }

  _clearFocus() {
    this._sig = null
    this._record = null
    this._go = null
    this._lostAt = null
    this._title?.setEnabled(false)
    this.menu.hide()
    this._resetDwell()
  }

  /**
   * Show what an action answered, for REPLY_MS: under the object's buttons
   * while one is in focus, else 0.7 m before the camera (placed once).
   */
  say(text, ms = REPLY_MS) {
    if (!this._active || !this._reply) return
    const s = String(text || '').trim()
    if (!s) return
    this._replyText.text = s.length > 220 ? s.slice(0, 219).trimEnd() + '…' : s
    this._reply.setEnabled(true)
    clearTimeout(this._replyTimer)
    this._replyTimer = setTimeout(() => this._reply?.setEnabled(false), ms)
    const cam = this.scene.activeCamera
    if (this._go?.root) { this._place(cam); return }
    if (!cam) return
    const fwd = cam.getForwardRay().direction.normalizeToNew()
    this._reply.position.copyFrom(cam.globalPosition.add(fwd.scale(FORWARD_DIST)).add(new this.B.Vector3(0, -0.12, 0)))
    this._reply.scaling.setAll(1)
  }

  dispose() {
    this.deactivate()
    clearTimeout(this._replyTimer)
    this._title?.dispose(); this._title = null
    this._reply?.dispose(); this._reply = null
  }

  // ── per frame, after the camera's inputs and the compass hook ─────────────
  _tick(cam) {
    if (!cam) return
    this._place(cam)
    this._dwell(cam)
  }

  // ── the reticles: DOM circles at each eye's optical centre ───────────────
  // (placed in onBeforeRender, once the rig cameras follow this frame's head)
  _showEyes() {
    const d = globalThis.document
    if (!d?.createElement || this._eyes) return
    const box = d.createElement('div')
    box.className = 'stereo-reticle'
    this._eyeDots = []
    for (const side of ['left', 'right']) {
      const eye = d.createElement('span')
      eye.className = 'stereo-eye ' + side
      const dot = d.createElement('i')
      eye.appendChild(dot)
      box.appendChild(eye)
      this._eyeDots.push(dot)
    }
    d.body.appendChild(box)
    this._eyes = box
    this._eyePos = null
  }

  _hideEyes() {
    this._eyes?.remove?.()
    this._eyes = null
    this._eyeDots = []
    this._eyePos = null
  }

  /**
   * Where the forward ray lands in each eye: the point 0.7 m ahead, projected
   * through the rig camera's view and projection (lens offset included; the
   * distortion is radial about that very centre, so it maps to itself).
   * Written as fractions of the canvas, only when they change.
   */
  _placeEyes(cam) {
    if (!this._eyes || !cam._rigCameras?.length) return
    const B = this.B
    const engine = this.scene.getEngine()
    const rw = engine.getRenderWidth(), rh = engine.getRenderHeight()
    const ahead = cam.globalPosition.add(cam.getForwardRay().direction.normalizeToNew().scale(FORWARD_DIST))
    const pos = []
    for (const rc of cam._rigCameras) {
      const vp = rc.viewport.toGlobal(rw, rh)
      const p = B.Vector3.Project(ahead, B.Matrix.Identity(), rc.getViewMatrix().multiply(rc.getProjectionMatrix()), vp)
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return
      pos.push([p.x / rw, p.y / rh])
    }
    const last = this._eyePos
    if (last && pos.every((q, i) => Math.abs(q[0] - last[i][0]) < 0.002 && Math.abs(q[1] - last[i][1]) < 0.002)) return
    this._eyePos = pos
    const eyes = this._eyes.children
    for (let i = 0; i < pos.length && i < eyes.length; i++) {
      eyes[i].style.left = (pos[i][0] * 100).toFixed(2) + '%'
      eyes[i].style.top = (pos[i][1] * 100).toFixed(2) + '%'
    }
  }

  /** The object's world bounds: {min, max, center}; a point for a root without geometry. */
  _bounds(root) {
    try {
      const { min, max } = root.getHierarchyBoundingVectors(true)
      if (min && max && Number.isFinite(min.x) && Number.isFinite(max.x)) return { min, max, center: this.B.Vector3.Center(min, max) }
    } catch {}
    const p = root.getAbsolutePosition ? root.getAbsolutePosition() : root.position
    return { min: p, max: p, center: p }
  }

  /** Card above the object, buttons below it, facing the camera, scaled with the distance. */
  _place(cam) {
    const B = this.B
    const root = this._go?.root
    if (!cam || !root) return
    const { min, max, center } = this._bounds(root)
    const camPos = cam.globalPosition
    const dist = B.Vector3.Distance(camPos, center)
    const k = Math.max(MIN_SCALE, dist / FORWARD_DIST)
    const dir = center.subtract(camPos).normalize()
    const rh = !!this.scene.useRightHandedSystem
    const right = (rh ? B.Vector3.Cross(dir, B.Axis.Y) : B.Vector3.Cross(B.Axis.Y, dir)).normalize()
    if (this._title?.isEnabled()) {
      this._title.position.set(center.x, max.y + TITLE_RAISE * k, center.z)
      this._title.scaling.setAll(k)
    }
    if (this.menu.buttonCount) {
      this.menu.layoutAt(new B.Vector3(center.x, min.y - MENU_DROP * k, center.z), right, k)
    }
    if (this._reply?.isEnabled()) {
      this._reply.position.set(center.x, min.y - REPLY_DROP * k, center.z)
      this._reply.scaling.setAll(k)
    }
  }

  /** Where the gaze goes: the camera's forward ray, long enough for buttons at a far object (a seam for tests). */
  gazeRay(cam) { return cam.getForwardRay(GAZE_RAY_M) }

  _dwell(cam) {
    const now = performance.now()
    const pick = this.scene.pickWithRay(this.gazeRay(cam), m => !!m.metadata?.isActionButton)
    const key = pick?.hit ? (pick.pickedMesh?.metadata?.actionKey || null) : null
    if (key !== this._dwellKey) {
      this._dwellKey = key
      this._dwellSince = now
      this._dwellFired = false
      this.menu.focusButton(key ? this.menu.indexOfKey(key) : -1)
    }
    const t = key && !this._dwellFired ? Math.min(1, (now - this._dwellSince) / this.dwellMs) : 0
    this._setProgress(t)
    if (key && !this._dwellFired && t >= 1) {
      this._dwellFired = true
      const idx = this.menu.indexOfKey(key)
      if (idx >= 0) { this.menu.focusButton(idx); this.menu.triggerFocused() }
    }
  }

  _resetDwell() {
    this._dwellKey = null
    this._dwellSince = 0
    this._dwellFired = false
    this._setProgress(0)
  }

  _setProgress(t) {
    const s = `scale(${Math.max(0, Math.min(1, t)).toFixed(3)})`
    for (const dot of this._eyeDots) if (dot.style.transform !== s) dot.style.transform = s
  }

  // ── meshes ───────────────────────────────────────────────────────────────
  _ensureMeshes() {
    if (this._title) return
    const B = this.B
    const title = B.MeshBuilder.CreatePlane('stereo-title', { width: TITLE_W, height: TITLE_H }, this.scene)
    title.billboardMode = B.Mesh.BILLBOARDMODE_ALL
    title.isPickable = false
    title.metadata = { guiPanel: true, stereoHud: true }
    title.renderingGroupId = 1
    const tt = GUI.AdvancedDynamicTexture.CreateForMesh(title, 512, 128)
    tt.background = 'rgba(10, 12, 18, 0.82)'
    const head = new GUI.TextBlock()
    head.color = '#cfd4dc'; head.fontSize = 26; head.top = -30
    head.fontFamily = 'system-ui, sans-serif'
    tt.addControl(head)
    const name = new GUI.TextBlock()
    name.color = '#ffffff'; name.fontSize = 40; name.top = 18; name.fontWeight = '600'
    name.fontFamily = 'system-ui, sans-serif'
    tt.addControl(name)
    title.setEnabled(false)
    this._title = title
    this._titleHead = head
    this._titleName = name

    // The reply card: what an action answered (the DOM toast spans both eyes).
    const reply = B.MeshBuilder.CreatePlane('stereo-reply', { width: REPLY_W, height: REPLY_H }, this.scene)
    reply.billboardMode = B.Mesh.BILLBOARDMODE_ALL
    reply.isPickable = false
    reply.metadata = { guiPanel: true, stereoHud: true }
    reply.renderingGroupId = 1
    const rp = GUI.AdvancedDynamicTexture.CreateForMesh(reply, 640, 280)
    rp.background = 'rgba(14, 30, 48, 0.9)'
    const replyText = new GUI.TextBlock()
    replyText.color = '#ffffff'; replyText.fontSize = 34; replyText.fontFamily = 'system-ui, sans-serif'
    replyText.textWrapping = GUI.TextWrapping.WordWrap
    replyText.paddingLeft = 24; replyText.paddingRight = 24; replyText.paddingTop = 16; replyText.paddingBottom = 16
    rp.addControl(replyText)
    reply.setEnabled(false)
    this._reply = reply
    this._replyText = replyText
  }

  _renderTitle(record) {
    if (!this._title) return
    let emoji = ''
    try { emoji = emojiOf(record) || '' } catch {}
    const typeText = TYPE_LABEL[record?.type] || record?.type || 'Objekt'
    this._titleHead.text = `${emoji ? emoji + ' ' : ''}${typeText}`.trim()
    const n = String(record?.name || record?.id || 'Objekt')
    this._titleName.text = n.length > 26 ? n.slice(0, 25).trimEnd() + '…' : n
    this._title.setEnabled(true)
  }
}
