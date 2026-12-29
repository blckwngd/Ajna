// ScannerView — the "Scanner" tab: a hand-held instrument that shows what is
// around the player. Mode rail, scope (map that turns with the player),
// read-out of the target, list of everything else.
//
// AIMING is press-and-hold on the scope: while the finger is down, whatever
// lies in the beam moves to the top; letting go locks it. Holding instead of a
// permanent mode, because a list that reorders with every hand movement could
// not be read. The set RANGE bounds what can be hit — with a wide range and
// the "Live" mode an aircraft is no longer hidden behind the nearest bench.
//
// ENERGY: everything here runs only while the tab is open and the page is
// visible, and a frame is drawn only when something changed.

import { t } from './i18n.js'
import { NearbyList } from './NearbyList.js'
import { TargetPanel } from './TargetPanel.js'
import { SCANNER_CSS } from './scannerStyles.js'
import { SCAN_MODES, ALL, scanMode } from './scanModes.js'
import { loadScanMap, nextRange, RANGES_M } from './scanMap.js'
import { bearingDeg, courseOf, rangeText, windName } from './scanReadings.js'
import { wgs84ToEnu } from './geoMath.js'

const KEY_THEME = 'ajna.scanner.theme'
const KEY_RANGES = 'ajna.scanner.ranges'

const FRAME_MS = 80            // 12 pictures a second follow a turning hand
const AIM_MS = 125             // the list follows the beam 8× a second
const HOLD_MS = 250            // shorter is a tap
const MOVE_TOLERANCE_PX = 12
const TAP_RADIUS_PX = 26
const BEAM_HALF_DEG = 24
const MAX_SIGNALS = 300        // nearest first
const HEADING_EPS_DEG = 0.4
const MOVE_EPS_M = 0.3
const RELOAD_SHARE = 0.35      // walked this share of the range: fetch the map again
const MAP_RETRY_MS = 15000
const TAPE_H = 40
const TAPE_PX_PER_DEG = 2.7

const COLORS = {
  dark: { scope: '#0d131a', ink: '#e6ebf0', dim: '#94a3b3', on: '#0b0f14', water: '#12283a', park: '#101d1a',
    building: '#17212b', outline: '#2b3947', minor: '#33424f', main: '#566a7b' },
  light: { scope: '#f8fafb', ink: '#17212b', dim: '#52606d', on: '#ffffff', water: '#d3e3ec', park: '#e6efe6',
    building: '#dde3e8', outline: '#c3ccd4', minor: '#a9b4bf', main: '#7d8a97' },
}
const FONT = '"Bahnschrift", "Roboto Condensed", sans-serif-condensed, system-ui, sans-serif'
const RAD = Math.PI / 180

const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)) } catch {} }
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180)

export class ScannerView {
  /**
   * @param {object} o
   * @param {object} o.ajna
   * @param {HTMLElement} o.container
   * @param {() => ({lat:number,lon:number,accuracy?:number}|null)} o.getPosition
   * @param {() => (number|null)} o.getHeading   degrees or null without a compass
   * @param {object} o.actions                   ObjectActions
   * @param {object|null} o.filters              shared AgentFilters
   * @param {(rec:object) => void} o.onShowOnMap
   * @param {(rec:object) => void} o.onEdit
   * @param {(rec:object|null) => void} [o.onAim]     what the beam touches right now
   * @param {(rec:object|null) => void} [o.onSelect]  what was locked or released
   */
  constructor({ ajna, container, getPosition, getHeading, actions, filters = null, onShowOnMap, onEdit, onAim, onSelect }) {
    Object.assign(this, { ajna, getPosition, getHeading, filters })
    this._theme = read(KEY_THEME, 'dark') === 'light' ? 'light' : 'dark'
    this._ranges = read(KEY_RANGES, {})
    this._signals = []
    this._pos = null
    this._map = null
    this._drawn = {}
    this._pointers = new Map()
    this._aiming = false
    this._active = false
    this._build(container)

    this.list = new NearbyList({
      ajna, container: this._el.list, getPosition, filters,
      onPick: (rec) => this.lock(rec.id),
      onData: ({ pos, all }) => this._setData(pos, all),
      onOben: (rec) => { this._aimed = rec?.id || null; onAim?.(rec); this._dirty = true },
      onAuswahl: (rec) => { onSelect?.(rec); this._dirty = true },
    })
    this.panel = new TargetPanel({
      ajna, container: this._el.target, actions, filters, onShowOnMap, onEdit,
      onRelease: () => this.release(),
    })
    this._offFilters = filters?.onChange?.(() => this._modeChanged()) || null
    this._modeChanged()
  }

  get mode() { return this.filters?.getMode?.() || ALL }
  get rangeM() { return this._ranges[this.mode] || scanMode(this.mode).rangeM }

  setActive(on) {
    if (on === this._active) return
    this._active = on
    this.list.setActive(on)
    if (on) { this._dirty = true; this._tick() }
    else { this._endAim(false); clearTimeout(this._timer); this._timer = null }
  }

  lock(id) {
    this.list.lock(id)
    this._dirty = true
  }

  release() {
    this.list.entsperren()
    this._dirty = true
  }

  destroy() {
    this.setActive(false)
    this._offFilters?.()
    this._resize?.disconnect()
    this.list.destroy()
    this._el.root.remove()
  }

  // ── Structure ─────────────────────────────────────────────────────────────

  _build(container) {
    if (!document.getElementById('ajna-scanner-style')) {
      const s = document.createElement('style')
      s.id = 'ajna-scanner-style'
      s.textContent = SCANNER_CSS
      document.head.appendChild(s)
    }
    const root = document.createElement('div')
    root.className = 'sc-root'
    root.innerHTML = `
      <div class="sc-body">
        <div class="sc-frame">
          <div class="sc-bar">
            <div class="sc-title" role="heading" aria-level="1"></div>
            <div class="sc-seg sc-gps"></div>
            <button type="button" class="sc-seg sc-theme"></button>
          </div>
          <div class="sc-rail" role="group"><div class="sc-bend"></div></div>
          <div class="sc-scope">
            <canvas role="img"></canvas>
            <div class="sc-zoom"><button type="button" data-step="-1">+</button><button type="button" data-step="1">−</button></div>
          </div>
        </div>
        <div class="sc-lower"><div class="sc-target" aria-live="polite"></div><div class="sc-list"></div></div>
      </div>`
    container.replaceChildren(root)
    const q = (s) => root.querySelector(s)
    this._el = { root, title: q('.sc-title'), gps: q('.sc-gps'), theme: q('.sc-theme'), rail: q('.sc-rail'),
      canvas: q('canvas'), target: q('.sc-target'), list: q('.sc-list'), zoom: [...root.querySelectorAll('.sc-zoom button')] }
    this._ctx = this._el.canvas.getContext('2d')
    this._el.rail.setAttribute('aria-label', t('Modus'))

    this._el.modes = SCAN_MODES.map(m => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sc-mode'
      b.dataset.mode = m.key
      b.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${m.icon}"/></svg><span></span>`
      b.querySelector('span').textContent = t(m.label)
      b.title = t(m.label)
      b.addEventListener('click', () => this.filters?.setMode?.(m.key))
      this._el.rail.appendChild(b)
      return b
    })
    for (const b of this._el.zoom) {
      b.setAttribute('aria-label', b.dataset.step === '1' ? t('Reichweite vergrößern') : t('Reichweite verkleinern'))
      b.addEventListener('click', () => this._setRange(nextRange(this.rangeM, Number(b.dataset.step))))
    }
    this._el.theme.addEventListener('click', () => {
      this._theme = this._theme === 'dark' ? 'light' : 'dark'
      write(KEY_THEME, this._theme)
      this._applyColors()
    })
    this._wirePointer()
    this._resize = new ResizeObserver(() => { this._dirty = true })
    this._resize.observe(this._el.canvas)
  }

  _modeChanged() {
    const mode = this.mode
    for (const b of this._el.modes) b.setAttribute('aria-pressed', String(b.dataset.mode === mode))
    this._el.title.textContent = `${t('Scanner')} · ${t(scanMode(mode).label)}`
    // A target the new mode hides must not stay on the read-out.
    const locked = this.list?.gesperrtesObjekt()
    if (locked && this.filters?.matches && !this.filters.matches(locked)) this.release()
    this._applyColors()
    this._rangeChanged()
  }

  _applyColors() {
    const { root, theme, modes } = this._el
    root.dataset.theme = this._theme
    root.style.setProperty('--sc-accent', scanMode(this.mode)[this._theme])
    for (const b of modes) b.style.setProperty('--m', scanMode(b.dataset.mode)[this._theme])
    for (const m of SCAN_MODES) root.style.setProperty(`--sc-mode-${m.key}`, m[this._theme])
    theme.textContent = this._theme === 'dark' ? '☀' : '☾'
    theme.title = this._theme === 'dark' ? t('Helle Ansicht') : t('Dunkle Ansicht')
    theme.setAttribute('aria-label', theme.title)
    this._dirty = true
  }

  _setRange(rangeM) {
    if (rangeM === this.rangeM) return
    this._ranges = { ...this._ranges, [this.mode]: rangeM }
    write(KEY_RANGES, this._ranges)
    this._rangeChanged()
  }

  _rangeChanged() {
    for (const b of this._el.zoom) b.disabled = nextRange(this.rangeM, Number(b.dataset.step)) === this.rangeM
    this._dirty = true
  }

  _setData(pos, all) {
    this._pos = pos
    this._signals = all
    this._dirty = true
  }

  // ── Pointer: tap, hold to aim, pinch for the range ────────────────────────

  _wirePointer() {
    const c = this._el.canvas
    const local = (ev) => { const r = c.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top } }
    const spread = () => { const [a, b] = [...this._pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }

    c.addEventListener('pointerdown', (ev) => {
      try { c.setPointerCapture(ev.pointerId) } catch {}
      this._pointers.set(ev.pointerId, local(ev))
      if (this._pointers.size === 1) {
        this._press = { ...local(ev), tap: true }
        this._holdTimer = setTimeout(() => this._startAim(), HOLD_MS)
      } else {
        this._endAim(false)
        this._press = null
        this._pinch = this._pointers.size === 2 ? { spread: spread(), rangeM: this.rangeM } : null
      }
    })
    c.addEventListener('pointermove', (ev) => {
      if (!this._pointers.has(ev.pointerId)) return
      const p = local(ev)
      this._pointers.set(ev.pointerId, p)
      if (this._pinch && this._pointers.size === 2) {
        const wanted = this._pinch.rangeM * this._pinch.spread / Math.max(20, spread())
        this._setRange(RANGES_M.reduce((a, b) => Math.abs(Math.log(b / wanted)) < Math.abs(Math.log(a / wanted)) ? b : a))
      } else if (this._press && !this._aiming && Math.hypot(p.x - this._press.x, p.y - this._press.y) > MOVE_TOLERANCE_PX) {
        this._press = null
        clearTimeout(this._holdTimer)
      }
    })
    const up = (ev) => {
      if (!this._pointers.delete(ev.pointerId)) return
      clearTimeout(this._holdTimer)
      if (this._pointers.size < 2) this._pinch = null
      if (this._aiming) this._endAim(true)
      else if (this._press && ev.type === 'pointerup') this._tap(this._press)
      this._press = null
    }
    // Slipping off the scope counts as letting go, otherwise aiming would hang.
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) c.addEventListener(type, up)
    c.addEventListener('contextmenu', ev => ev.preventDefault())
    c.addEventListener('wheel', (ev) => { ev.preventDefault(); this._setRange(nextRange(this.rangeM, ev.deltaY > 0 ? 1 : -1)) }, { passive: false })
  }

  _tap({ x, y }) {
    let best = null, bestD = TAP_RADIUS_PX
    for (const s of this._hits || []) {
      const d = Math.hypot(s.x - x, s.y - y)
      if (d < bestD) { best = s; bestD = d }
    }
    if (best) this.lock(best.id)
    else this.release()
  }

  _startAim() {
    // Without a compass there is nothing to aim with — say so instead of
    // pretending.
    if (this.getHeading() === null) { this._noCompass = true; this._dirty = true; return }
    this._aiming = true
    this._aimed = null
    const band = { minM: 0, maxM: this.rangeM, coneDeg: BEAM_HALF_DEG }
    const step = () => this.list.setPeilung(this.getHeading(), band)
    step()
    this._aimTimer = setInterval(step, AIM_MS)
    this._dirty = true
  }

  _endAim(lock) {
    clearTimeout(this._holdTimer)
    clearInterval(this._aimTimer)
    if (!this._aiming) return
    this._aiming = false
    if (lock && this._aimed) this.list.sperreOben()
    else this.list.entsperren()
    this._aimed = null
    this._dirty = true
  }

  // ── Frame loop ────────────────────────────────────────────────────────────

  _tick() {
    if (!this._active) return
    this._timer = setTimeout(() => this._tick(), FRAME_MS)
    if (document.hidden) return
    const pos = this.getPosition()
    if (pos && Number.isFinite(pos.lat)) this._pos = pos
    const heading = this.getHeading()
    const d = this._drawn
    const turned = (heading === null) !== (d.heading === null) || (heading !== null && angleDiff(heading, d.heading ?? 0) > HEADING_EPS_DEG)
    const moved = this._pos && (!d.pos || distance(d.pos, this._pos) > MOVE_EPS_M)
    // The read-out shows an age; once a second is enough for that.
    const now = Date.now()
    if (!this._dirty && !turned && !moved && now - (d.at || 0) < 1000) return
    this._dirty = false
    this._drawn = { heading, pos: this._pos, at: now }
    if (heading !== null) this._noCompass = false
    this._updateMap(now)
    this._draw(heading)
    if (turned) this.list.setHeading(heading)
    this._updateReadout()
  }

  /** Fetch the map again when the range changed or the player walked on. */
  _updateMap(now) {
    const pos = this._pos, rangeM = this.rangeM
    if (!pos || this._loading || now < (this._retryAt || 0)) return
    const m = this._map
    if (m && m.rangeM === rangeM && distance(m.anchor, pos) < rangeM * RELOAD_SHARE) return
    this._loading = true
    loadScanMap(pos.lat, pos.lon, rangeM)
      .then(map => { this._map = map; this._retryAt = 0 })
      .catch(err => { this._retryAt = Date.now() + MAP_RETRY_MS; console.warn('[scanner] map:', err?.message || err) })
      .finally(() => { this._loading = false; this._dirty = true })
  }

  _target() {
    if (this._aiming) return this._aimed ? this.ajna.getObjectById(this._aimed) : null
    return this.list.gesperrtesObjekt()
  }

  _updateReadout() {
    const pos = this._pos
    const acc = Number(pos?.accuracy)
    const gps = !pos ? t('Kein GPS') : acc > 0 ? `GPS ±${Math.max(1, Math.round(acc))} m` : 'GPS'
    if (this._el.gps.textContent !== gps) this._el.gps.textContent = gps

    const rec = this._target()
    if (rec && pos && Number.isFinite(rec.lat)) {
      this.panel.show(rec, { distanceM: distance(pos, rec), bearing: bearingDeg(pos, rec), locked: !this._aiming })
    } else {
      this.panel.clear(this._noCompass ? t('Kein Kompass. Tippe ein Signal an.')
        : this._aiming ? t('Nichts in dieser Richtung.')
          : t('Halten und schwenken, oder ein Signal antippen.'))
    }
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  _draw(headingOrNull) {
    const cv = this._el.canvas, ctx = this._ctx
    const W = cv.clientWidth, H = cv.clientHeight
    if (!W || !H) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
    }
    const c = COLORS[this._theme], accent = scanMode(this.mode)[this._theme]
    const heading = headingOrNull ?? 0
    const cx = W / 2, cy = TAPE_H + (H - TAPE_H) / 2
    const radius = Math.max(40, Math.min(W / 2, (H - TAPE_H) / 2) - 10)
    const k = radius / this.rangeM
    const v = { ctx, W, H, cx, cy, radius, k, c, accent, heading, rot: -heading * RAD }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = c.scope
    ctx.fillRect(0, 0, W, H)
    if (this._map && this._pos) this._drawMap(v)
    if (headingOrNull !== null) this._drawBeam(v)
    this._drawRings(v)
    const count = this._drawSignals(v)
    this._drawPlayer(v)
    this._drawTape(v, headingOrNull)
    const summary = t('{n} Signale · {range}', { n: count, range: rangeText(this.rangeM) })
    this._label(v, summary, 12, H - 12, 'left', c.ink, 14)
    if (this._map) this._label(v, '© OpenStreetMap', W - 24, H - 12, 'right', c.dim, 10)
    cv.setAttribute('aria-label', summary)
  }

  _drawMap({ ctx, cx, cy, k, c, rot }) {
    const { anchor, paths } = this._map
    const off = wgs84ToEnu(this._pos, anchor.lat, anchor.lon, 0)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(rot)
    ctx.scale(k, k)
    ctx.translate(off.E, -off.N)
    const fill = (name, color) => { if (paths[name]) { ctx.fillStyle = color; ctx.fill(paths[name], 'evenodd') } }
    const line = (name, color, px, dash = []) => {
      if (!paths[name]) return
      ctx.strokeStyle = color; ctx.lineWidth = px / k; ctx.setLineDash(dash.map(d => d / k)); ctx.stroke(paths[name])
    }
    const near = this.rangeM <= 1000
    fill('park', c.park)
    fill('water', c.water)
    line('river', c.water, near ? 3 : 1.5)
    fill('building', c.building)
    line('building', c.outline, 0.7)
    line('minor', c.minor, 1)
    line('main', c.main, near ? 2 : 1.2)
    line('rail', c.minor, 0.9, [4, 3])
    ctx.restore()
  }

  _drawBeam({ ctx, cx, cy, W, H, accent }) {
    const r = Math.hypot(W, H)
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.6)
    g.addColorStop(0, accent + (this._aiming ? '80' : '40'))
    g.addColorStop(1, accent + '00')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, r, -Math.PI / 2 - BEAM_HALF_DEG * RAD, -Math.PI / 2 + BEAM_HALF_DEG * RAD)
    ctx.fill()
  }

  _drawRings(v) {
    const { ctx, W, cx, cy, radius, accent, c } = v
    ctx.strokeStyle = accent
    ctx.lineWidth = 1
    for (const share of [0.5, 1]) {
      ctx.globalAlpha = 0.65
      ctx.beginPath(); ctx.arc(cx, cy, radius * share, 0, Math.PI * 2); ctx.stroke()
      ctx.globalAlpha = 1
      // On a narrow scope the outer label would run into the summary, which
      // names the range anyway.
      if (share === 1 && W < 300) continue
      this._label(v, rangeText(this.rangeM * share), cx, cy + radius * share + (share === 1 ? -5 : 4), 'center', c.dim, 12)
    }
  }

  /** @returns {number} signals within the range */
  _drawSignals(v) {
    const { ctx, W, H, cx, cy, k, c, rot } = v
    const cos = Math.cos(rot), sin = Math.sin(rot)
    const targetId = this._target()?.id
    const inRange = this._pos ? this._signals.filter(s => s.d <= this.rangeM) : []
    const shown = [...inRange].sort((a, b) => a.d - b.d).slice(0, MAX_SIGNALS)
    if (targetId && !shown.some(s => s.o.id === targetId)) {
      const hit = this._signals.find(s => s.o.id === targetId)
      if (hit) shown.push(hit)
    }
    this._hits = []
    let target = null
    // Far ones first, so near ones lie on top.
    for (const { o } of shown.reverse()) {
      const e = wgs84ToEnu(this._pos, o.lat, o.lon, 0)
      const x = cx + (e.E * cos + e.N * sin) * k
      const y = cy + (e.E * sin - e.N * cos) * k
      if (x < 0 || x > W || y < TAPE_H || y > H) continue
      this._hits.push({ id: o.id, x, y })
      const mode = this.mode === ALL ? (this.filters?.modeOf?.(o) || ALL) : this.mode
      ctx.fillStyle = scanMode(mode)[this._theme]
      ctx.strokeStyle = c.scope
      ctx.lineWidth = 2
      ctx.save()
      ctx.translate(x, y)
      signalShape(ctx, mode, courseOf(o), rot)
      ctx.stroke(); ctx.fill()
      ctx.restore()
      if (o.id === targetId) target = { o, x, y }
    }
    if (target) this._drawBracket(v, target)
    return inRange.length
  }

  _drawBracket(v, { o, x, y }) {
    const { ctx, W, c } = v
    const z = 15, q = 6
    ctx.strokeStyle = c.ink
    ctx.lineWidth = 2
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath()
      ctx.moveTo(x + i * z, y + j * (z - q)); ctx.lineTo(x + i * z, y + j * z); ctx.lineTo(x + i * (z - q), y + j * z)
      ctx.stroke()
    }
    const left = x < W / 2
    let name = String(NearbyList.nameOf(o))
    if (name.length > 22) name = `${name.slice(0, 21)}…`
    this._label(v, name, x + (left ? 22 : -22), y + 5, left ? 'left' : 'right', c.ink, 15)
  }

  _drawPlayer({ ctx, cx, cy, c }) {
    ctx.fillStyle = c.ink
    ctx.strokeStyle = c.scope
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(cx, cy - 11); ctx.lineTo(cx + 8, cy + 9); ctx.lineTo(cx, cy + 4); ctx.lineTo(cx - 8, cy + 9)
    ctx.closePath()
    ctx.stroke(); ctx.fill()
  }

  _drawTape(v, headingOrNull) {
    const { ctx, W, cx, c, accent, heading } = v
    ctx.globalAlpha = 0.9
    ctx.fillStyle = c.scope
    ctx.fillRect(0, 0, W, TAPE_H)
    ctx.globalAlpha = 1
    ctx.strokeStyle = c.dim
    ctx.lineWidth = 1
    const span = Math.ceil(W / 2 / TAPE_PX_PER_DEG / 5) * 5
    for (let d = Math.ceil((heading - span) / 5) * 5; d <= heading + span; d += 5) {
      const x = cx + (d - heading) * TAPE_PX_PER_DEG
      if (x < 8 || x > W - 8) continue
      const deg = ((d % 360) + 360) % 360
      ctx.beginPath(); ctx.moveTo(x, TAPE_H); ctx.lineTo(x, deg % 15 ? TAPE_H - 5 : TAPE_H - 9); ctx.stroke()
      if (deg % 45 === 0 && Math.abs(x - cx) > 34) this._label(v, windName(deg), x, 25, 'center', c.ink, 14)
    }
    // Without a compass the map is simply north up; no invented degrees.
    const text = headingOrNull === null ? t('N') : `${Math.round(heading) % 360}°`
    ctx.fillStyle = headingOrNull === null ? c.dim : accent
    ctx.beginPath(); ctx.roundRect(cx - 27, 5, 54, 24, 12); ctx.fill()
    ctx.beginPath(); ctx.moveTo(cx - 5, 30); ctx.lineTo(cx + 5, 30); ctx.lineTo(cx, 38); ctx.fill()
    ctx.fillStyle = c.on
    ctx.font = `600 16px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText(text, cx, 23)
  }

  _label({ ctx, c }, text, x, y, align, color, px) {
    ctx.save()
    ctx.font = `500 ${px}px ${FONT}`
    ctx.textAlign = align
    ctx.lineJoin = 'round'
    ctx.lineWidth = 4
    ctx.strokeStyle = c.scope
    ctx.strokeText(text, x, y)
    ctx.fillStyle = color
    ctx.fillText(text, x, y)
    ctx.restore()
  }
}

function distance(a, b) {
  const e = wgs84ToEnu(a, b.lat, b.lon, 0)
  return Math.hypot(e.E, e.N)
}

/** Moving things are arrows, the rest differs by theme — readable without colour. */
function signalShape(ctx, mode, course, rot) {
  ctx.beginPath()
  if (course !== null) {
    ctx.rotate(rot + course * RAD)
    ctx.moveTo(0, -9); ctx.lineTo(6, 7); ctx.lineTo(0, 4); ctx.lineTo(-6, 7); ctx.closePath()
  } else if (mode === 'tech') ctx.rect(-5.5, -5.5, 11, 11)
  else if (mode === 'game') { ctx.moveTo(0, -7.5); ctx.lineTo(7.5, 0); ctx.lineTo(0, 7.5); ctx.lineTo(-7.5, 0); ctx.closePath() }
  else if (mode === 'people') { ctx.moveTo(0, -7); ctx.lineTo(7, 6); ctx.lineTo(-7, 6); ctx.closePath() }
  else ctx.arc(0, 0, 6, 0, Math.PI * 2)
}
