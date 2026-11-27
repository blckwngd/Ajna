// StereoHud — the flat AR view's overlays for the stereo split (StereoView),
// as DOM over the canvas, one copy per eye:
//   • a reticle per eye at a FIXED screen position (CSS: the eye's lens
//     centre, .stereo-eye in index.html), its dot growing while the gaze dwells
//   • a title card for the object under gaze (emoji, type, name), above the
//     object's projected top
//   • the object's actions as buttons below its projected bottom — chosen by
//     looking at one for `dwellMs` (there is no touch in a headset; the only
//     tap is the exit)
//   • a reply card with what an action answered, under the buttons, or on
//     its own in the lower part of each eye when nothing is in focus
//
// Why DOM and not meshes: text in a Babylon GUI texture (512 px for a card,
// scaled up with the distance, then resampled by the lens post-process) was
// unreadable on the phone, while the DOM reticle and the ArUco outlines in the
// same picture were sharp (27.11.2026). DOM text is drawn at screen resolution,
// in the same undistorted space as the passthrough video and the overlays.
//
// Placement: card and buttons hang at the OBJECT — its bounds' top and bottom
// are projected through each eye camera every frame, so they stay put when
// the head turns (a menu that follows the head can never be looked at) and
// move with the object when the player's position jumps (GPS, marker snap).
// This runs in the scene's onBeforeRenderObservable: Babylon moves the eye
// cameras in _updateRigCameras, AFTER the camera's onAfterCheckInputs — in
// there they are a frame old, and the rings swam (measured 26.11.2026).
//
// Gaze: the reticle is a fixed screen point per eye, so "the gaze is on a
// button" is a 2D test — the left eye's reticle point inside the button's box
// (with a margin; the right eye shows the same layout). Looking down to a
// button takes the object out of the gaze loop's pick, so a lost focus is held
// for HOLD_MS (and for as long as the gaze rests on a button). A slip off the
// buttons shorter than DWELL_GRACE_MS does not reset the dwell. After a
// triggered action the buttons stay away until the gaze moves to another
// object — otherwise the same button would fire again every dwell.

import { emojiOf } from './Appearance.js'
import { TYPE_LABEL } from './SpawnHere.js'

/** Lens centre as a fraction of an eye's half (VRCameraMetrics lensCenterOffset 0.152 → 0.5 + 0.076). CSS: 28.8 % / 71.2 % of the full width. */
export const EYE_CENTRE = 0.576
export const REPLY_MS = 7000
const MAX_ACTIONS = 3
const MAX_TEXT = 220
export const DWELL_MS = 1200
export const DWELL_GRACE_MS = 350   // the gaze may slip off the buttons this long without losing the dwell
const DWELL_SLACK_PX = 12           // margin around a button that still counts as "on it"
export const HOLD_MS = 2500         // focus survives this long without the object under gaze

export class StereoHud {
  /**
   * @param {{B: object, scene: object, getActions: (rec: object) => Array<{key: string, label?: string}>,
   *          onAction: (rec: object, key: string) => void, dwellMs?: number, doc?: Document}} o
   */
  constructor({ B, scene, getActions, onAction, dwellMs = DWELL_MS, doc = globalThis.document }) {
    this.B = B
    this.scene = scene
    this.getActions = getActions
    this.onAction = onAction
    this.dwellMs = dwellMs
    this.doc = doc
    this._active = false
    this._observer = null
    this._go = null
    this._record = null
    this._sig = null
    this._lostAt = null
    this._actions = []
    this._eyes = null        // DOM: reticle container with one circle per eye
    this._eyeDots = []
    this._hud = null         // DOM: layer with one copy of card/buttons/reply per eye
    this._views = []         // per eye: {root, card, head, name, stack, actions, reply}
    this._placed = []        // per eye: last written positions, to skip equal writes
    this._replyTimer = null
    this._replyOn = false
    this._dwellKey = null
    this._dwellSince = 0
    this._dwellFired = false
    this._dwellLeftAt = null
  }

  get active() { return this._active }

  activate() {
    if (this._active) return
    this._active = true
    this._build()
    this._observer = this.scene.onBeforeRenderObservable?.add?.(() => this._tick(this.scene.activeCamera)) || null
  }

  deactivate() {
    if (!this._active) return
    this._active = false
    if (this._observer) { this.scene.onBeforeRenderObservable.remove(this._observer); this._observer = null }
    clearTimeout(this._replyTimer); this._replyTimer = null; this._replyOn = false
    this._go = null
    this._record = null
    this._sig = null
    this._lostAt = null
    this._actions = []
    this._resetDwell()
    this._eyes?.remove?.(); this._eyes = null; this._eyeDots = []
    this._hud?.remove?.(); this._hud = null; this._views = []; this._placed = []
  }

  dispose() { this.deactivate() }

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
    this._actions = go ? actions : []
    this._renderTitle(record)
    this._renderActions(this._actions)
    this._resetDwell()
    this._place(this.scene.activeCamera)
  }

  _clearFocus() {
    this._sig = null
    this._record = null
    this._go = null
    this._lostAt = null
    this._actions = []
    for (const v of this._views) { v.card.hidden = true; v.actions.hidden = true; v.actions.replaceChildren() }
    this._resetDwell()
    this._layoutReply()
  }

  /** Show what an action answered, for REPLY_MS: under the object's buttons while one is in focus, else on its own. */
  say(text, ms = REPLY_MS) {
    if (!this._active) return
    const s = String(text || '').trim()
    if (!s) return
    const shown = s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1).trimEnd() + '…' : s
    for (const v of this._views) { v.reply.textContent = shown; v.reply.hidden = false }
    this._replyOn = true
    clearTimeout(this._replyTimer)
    this._replyTimer = setTimeout(() => { this._replyOn = false; for (const v of this._views) v.reply.hidden = true; this._layoutReply() }, ms)
    this._layoutReply()
  }

  /** The reply sits in the stack under the buttons while something is in focus, else free in the lower part of the eye. */
  _layoutReply() {
    const free = !this._go
    for (const v of this._views) {
      v.reply.classList.toggle('free', free)
      if (free) v.root.appendChild(v.reply); else v.stack.appendChild(v.reply)
      v.stack.hidden = this._actions.length === 0 && (free || !this._replyOn)
    }
    this._placed.fill(null)   // widths changed: place again, the edge clamp depends on them
  }

  // ── per frame, once the eye cameras follow this frame's head ──────────────
  _tick(cam, now = performance.now()) {
    if (!cam) return
    this._place(cam)
    this._dwell(now)
  }

  // ── DOM ───────────────────────────────────────────────────────────────────
  _build() {
    const d = this.doc
    if (!d?.createElement || this._hud) return
    // The reticles.
    const eyes = d.createElement('div')
    eyes.className = 'stereo-reticle'
    this._eyeDots = []
    for (const side of ['left', 'right']) {
      const eye = d.createElement('span')
      eye.className = 'stereo-eye ' + side
      const dot = d.createElement('i')
      eye.appendChild(dot)
      eyes.appendChild(eye)
      this._eyeDots.push(dot)
    }
    d.body.appendChild(eyes)
    this._eyes = eyes
    // Card, buttons and reply, once per eye.
    const hud = d.createElement('div')
    hud.className = 'stereo-hud'
    this._views = []
    this._placed = []
    for (const side of ['left', 'right']) {
      const root = d.createElement('div')
      root.className = 'stereo-hud-eye ' + side
      const card = d.createElement('div'); card.className = 'stereo-card'; card.hidden = true
      const head = d.createElement('div'); head.className = 'head'
      const name = d.createElement('div'); name.className = 'name'
      card.appendChild(head); card.appendChild(name)
      const stack = d.createElement('div'); stack.className = 'stereo-stack'; stack.hidden = true
      const actions = d.createElement('div'); actions.className = 'stereo-actions'; actions.hidden = true
      const reply = d.createElement('div'); reply.className = 'stereo-reply'; reply.hidden = true
      stack.appendChild(actions); stack.appendChild(reply)
      root.appendChild(card); root.appendChild(stack)
      hud.appendChild(root)
      this._views.push({ root, card, head, name, stack, actions, reply })
      this._placed.push(null)
    }
    d.body.appendChild(hud)
    this._hud = hud
  }

  _renderTitle(record) {
    let emoji = ''
    try { emoji = emojiOf(record) || '' } catch {}
    const typeText = TYPE_LABEL[record?.type] || record?.type || 'Objekt'
    const n = String(record?.name || record?.id || 'Objekt')
    const head = `${emoji ? emoji + ' ' : ''}${typeText}`.trim()
    const name = n.length > 32 ? n.slice(0, 31).trimEnd() + '…' : n
    for (const v of this._views) { v.head.textContent = head; v.name.textContent = name; v.card.hidden = false }
  }

  _renderActions(actions) {
    const d = this.doc
    for (const v of this._views) {
      v.actions.replaceChildren()
      for (const a of actions) {
        const b = d.createElement('span')
        b.className = 'stereo-action'
        b.dataset.key = a.key
        b.textContent = a.label || a.key
        v.actions.appendChild(b)
      }
      v.actions.hidden = actions.length === 0
    }
    this._layoutReply()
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

  /**
   * Card above the object, buttons (and the reply) below it: the bounds' top
   * and bottom projected through each eye camera, written as percentages of
   * that eye's half. Behind the eye → hidden.
   */
  _place(cam) {
    const B = this.B
    const root = this._go?.root
    if (!cam || !root || !this._views.length || !cam._rigCameras?.length) return
    const { min, max, center } = this._bounds(root)
    const top = new B.Vector3(center.x, max.y, center.z)
    const bottom = new B.Vector3(center.x, min.y, center.z)
    const engine = this.scene.getEngine()
    const rw = engine.getRenderWidth(), rh = engine.getRenderHeight()
    const rhs = !!this.scene.useRightHandedSystem
    const identity = B.Matrix.Identity()
    for (let i = 0; i < this._views.length && i < cam._rigCameras.length; i++) {
      const rc = cam._rigCameras[i]
      const view = rc.getViewMatrix()
      const vp = view.multiply(rc.getProjectionMatrix())
      const port = rc.viewport.toGlobal(rw, rh)
      const inView = B.Vector3.TransformCoordinates(center, view)
      const behind = rhs ? inView.z > 0 : inView.z < 0
      const pt = B.Vector3.Project(top, identity, vp, port)
      const pb = B.Vector3.Project(bottom, identity, vp, port)
      // Fractions of the full canvas → percentages of this eye's half.
      const x0 = i * 0.5
      const pos = behind || ![pt.x, pt.y, pb.x, pb.y].every(Number.isFinite) ? null
        : [(pt.x / rw - x0) / 0.5 * 100, pt.y / rh * 100, (pb.x / rw - x0) / 0.5 * 100, pb.y / rh * 100]
      const last = this._placed[i]
      if (pos && last && pos.every((q, k) => Math.abs(q - last[k]) < 0.05)) continue
      this._placed[i] = pos
      const v = this._views[i]
      if (!pos) { v.card.style.visibility = 'hidden'; v.stack.style.visibility = 'hidden'; continue }
      v.card.style.visibility = ''; v.stack.style.visibility = ''
      // Kept inside the eye: a box centred near the half's edge was cut off.
      const halfW = v.root.clientWidth || 0
      const keepIn = (x, el) => { const w = halfW ? (el.offsetWidth || 0) / halfW * 50 : 0; return Math.min(Math.max(x, w + 1), 99 - w) }
      v.card.style.left = keepIn(pos[0], v.card).toFixed(2) + '%'; v.card.style.top = pos[1].toFixed(2) + '%'
      v.stack.style.left = keepIn(pos[2], v.stack).toFixed(2) + '%'; v.stack.style.top = pos[3].toFixed(2) + '%'
    }
  }

  // ── gaze: the reticle point against the buttons' boxes ────────────────────
  /** The left eye's reticle in CSS px: {x, y}, or null without layout. */
  gazePoint() {
    const v = this._views[0]
    const r = v?.root?.getBoundingClientRect?.()
    if (!r || !(r.width > 0)) return null
    return { x: r.left + r.width * EYE_CENTRE, y: r.top + r.height * 0.5 }
  }

  _keyUnderGaze() {
    const v = this._views[0]
    if (!v || v.actions.hidden || !this._actions.length) return null
    const g = this.gazePoint()
    if (!g) return null
    for (const b of v.actions.children) {
      const r = b.getBoundingClientRect?.()
      if (!r) continue
      if (g.x >= r.left - DWELL_SLACK_PX && g.x <= r.right + DWELL_SLACK_PX && g.y >= r.top - DWELL_SLACK_PX && g.y <= r.bottom + DWELL_SLACK_PX) return b.dataset?.key || null
    }
    return null
  }

  _dwell(now) {
    let key = this._keyUnderGaze()
    // Off every button: the running dwell survives a short slip (a strict
    // per-frame hit reset the ring on every tremor, phone 26.11.2026).
    if (!key && this._dwellKey && !this._dwellFired) {
      if (this._dwellLeftAt == null) this._dwellLeftAt = now
      if (now - this._dwellLeftAt < DWELL_GRACE_MS) key = this._dwellKey
    } else this._dwellLeftAt = null
    if (key !== this._dwellKey) {
      this._dwellKey = key
      this._dwellSince = now
      this._dwellFired = false
      this._focusButton(key)
    }
    const t = key && !this._dwellFired ? Math.min(1, (now - this._dwellSince) / this.dwellMs) : 0
    this._setProgress(t)
    if (key && !this._dwellFired && t >= 1) {
      this._dwellFired = true
      const record = this._record
      this._actions = []
      for (const v of this._views) { v.actions.hidden = true; v.actions.replaceChildren() }
      this._layoutReply()
      try { this.onAction?.(record, key) } catch (e) { console.warn('[stereo] Aktion:', e?.message || e) }
    }
  }

  _focusButton(key) {
    for (const v of this._views) for (const b of v.actions.children) b.classList?.toggle('focus', !!key && b.dataset?.key === key)
  }

  _resetDwell() {
    this._dwellKey = null
    this._dwellSince = 0
    this._dwellFired = false
    this._dwellLeftAt = null
    this._focusButton(null)
    this._setProgress(0)
  }

  _setProgress(t) {
    const s = `scale(${Math.max(0, Math.min(1, t)).toFixed(3)})`
    for (const dot of this._eyeDots) if (dot.style.transform !== s) dot.style.transform = s
  }
}
