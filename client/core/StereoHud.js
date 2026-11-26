// StereoHud — the flat AR view's overlays, done inside the scene for the stereo
// split (StereoView). The DOM card, the quick actions at the right edge and
// the reticle sit on one screen half and cannot be read through a headset;
// here they are meshes before the camera, drawn for both eyes:
//   • a reticle at the centre, with a dot that grows while the gaze dwells
//   • a title card for the object under gaze (emoji, type, name)
//   • the InWorldActionMenu with the same actions as the context menu —
//     chosen by looking at a button for `dwellMs` (there is no touch in a
//     headset; the only tap is the exit)
//
// The reticle rides along before the active camera (the rig's parent) every
// frame; card and menu are placed ONCE when an object comes into focus and
// stay there in the world — a menu that follows the head can never be looked
// at. Looking down to a button takes the object out of the gaze loop's pick,
// so a lost focus is held for HOLD_MS (and for as long as the gaze rests on a
// button) before card and menu go. The gaze loop in main.js keeps picking
// the object through the rig's parent camera and hands the live record in
// through focus(); after a triggered action the menu stays away until the
// gaze moves to another object — otherwise the same button would fire again
// every dwell.

import * as GUI from "babylonjs-gui"
import { emojiOf } from './Appearance.js'
import { TYPE_LABEL } from './SpawnHere.js'

const FORWARD_DIST = 0.7     // metres before the camera (same plane as the menu)
const TITLE_RAISE = 0.2      // above the line of sight
const TITLE_W = 0.46, TITLE_H = 0.12
const RETICLE_SIZE = 0.028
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
    this._reticle = null
    this._dot = null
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
    this._reticle.setEnabled(true)
    this.menu.followCamera = false
    this._observer = this.scene.onBeforeRenderObservable.add(() => this._tick())
  }

  deactivate() {
    if (!this._active) return
    this._active = false
    if (this._observer) { this.scene.onBeforeRenderObservable.remove(this._observer); this._observer = null }
    this._reticle?.setEnabled(false)
    this._title?.setEnabled(false)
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
    if (sig === this._sig) return
    this._sig = sig
    this._placeTitle(record)
    this._resetDwell()
    if (actions.length && go) this.menu.show(go, record.name || record.id, actions, key => this.onAction?.(record, key))
    else this.menu.hide()
  }

  _clearFocus() {
    this._sig = null
    this._record = null
    this._lostAt = null
    this._title?.setEnabled(false)
    this.menu.hide()
    this._resetDwell()
  }

  dispose() {
    this.deactivate()
    this._reticle?.dispose(); this._reticle = null
    this._title?.dispose(); this._title = null
  }

  // ── per frame ────────────────────────────────────────────────────────────
  _tick() {
    const cam = this.scene.activeCamera
    if (!cam) return
    const camPos = cam.globalPosition
    const fwd = cam.getForwardRay().direction.normalizeToNew()
    this._reticle.position.copyFrom(camPos.add(fwd.scale(FORWARD_DIST)))
    this._dwell(cam)
  }

  /** The card, placed once above the direction the object was seen in (world-locked, like the menu). */
  _placeTitle(record) {
    const B = this.B
    const cam = this.scene.activeCamera
    if (!cam || !this._title) return
    const fwd = cam.getForwardRay().direction.normalizeToNew()
    const right = B.Vector3.Cross(B.Axis.Y, fwd).normalize()
    const up = B.Vector3.Cross(fwd, right).normalize()
    this._title.position.copyFrom(cam.globalPosition.add(fwd.scale(FORWARD_DIST)).add(up.scale(TITLE_RAISE)))
    this._renderTitle(record)
  }

  /** Where the gaze goes: the camera's forward ray (a seam for tests). */
  gazeRay(cam) { return cam.getForwardRay(3) }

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
    if (!this._dot) return
    this._dot.isVisible = t > 0
    const s = Math.max(0.001, 0.8 * t)
    this._dot.width = s
    this._dot.height = s
  }

  // ── meshes ───────────────────────────────────────────────────────────────
  _ensureMeshes() {
    if (this._reticle) return
    const B = this.B
    const reticle = B.MeshBuilder.CreatePlane('stereo-reticle', { width: RETICLE_SIZE, height: RETICLE_SIZE }, this.scene)
    reticle.billboardMode = B.Mesh.BILLBOARDMODE_ALL
    reticle.isPickable = false
    reticle.metadata = { guiPanel: true, stereoHud: true }
    reticle.renderingGroupId = 2
    const rt = GUI.AdvancedDynamicTexture.CreateForMesh(reticle, 128, 128)
    const ring = new GUI.Ellipse()
    ring.width = 0.9; ring.height = 0.9
    ring.thickness = 10; ring.color = '#ffffff'; ring.background = 'transparent'
    rt.addControl(ring)
    const dot = new GUI.Ellipse()
    dot.width = 0.001; dot.height = 0.001
    dot.thickness = 0; dot.background = '#ffffff'; dot.isVisible = false
    rt.addControl(dot)
    this._reticle = reticle
    this._dot = dot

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
