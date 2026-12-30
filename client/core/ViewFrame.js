// ViewFrame — what lies on top of the map and the AR picture: the title bar
// with its segments and the mode rail. The scanner has the same parts built
// into its own layout.

import { t } from './i18n.js'
import { SCAN_MODES, ALL } from './scanModes.js'
import { icon } from './icons.js'

/** "GPS ±4 m" — the same words in every view. */
export function gpsText(pos) {
  if (!pos || pos.source === 'last') return t('Kein GPS')
  const acc = Number(pos.accuracy)
  return acc > 0 ? `GPS ±${Math.max(1, Math.round(acc))} m` : 'GPS'
}

export class ViewFrame {
  /**
   * @param {{parent:HTMLElement, title:string, filters?:object|null, folded?:boolean}} o
   *   folded: only the active mode is visible, a tap shows the others (AR —
   *   nothing may cover the picture).
   */
  constructor({ parent, title, filters = null, folded = false }) {
    this.filters = filters
    this.folded = folded
    this.el = document.createElement('div')
    this.el.className = 'ui-frame'
    this.bar = document.createElement('div')
    this.bar.className = 'ui-bar'
    const h = document.createElement('div')
    h.className = 'ui-bar-title'
    h.setAttribute('role', 'heading')
    h.setAttribute('aria-level', '1')
    h.textContent = title
    this.bar.appendChild(h)
    this.el.appendChild(this.bar)
    if (filters?.getMode) this._buildRail()
    parent.appendChild(this.el)
    this._onOutside = (ev) => { if (!this.el.contains(ev.target)) this.closeAll() }
    document.addEventListener('pointerdown', this._onOutside, true)
  }

  /** Text segment (no `onClick`) or button in the title bar. */
  addSegment({ html = '', label = '', onClick = null }) {
    const el = document.createElement(onClick ? 'button' : 'div')
    el.className = 'ui-seg'
    el.innerHTML = html
    if (label) { el.title = label; el.setAttribute('aria-label', label) }
    if (onClick) { el.type = 'button'; el.addEventListener('click', () => onClick(el)) }
    this.bar.insertBefore(el, this.bar.querySelector(':scope > [data-last]'))
    return el
  }

  /**
   * Button in the bar that opens a small menu.
   * @param {{html:string, label:string, items:() => Array<{label:string, checked?:boolean, onClick:() => void}>}} o
   */
  addMenu({ html, label, items }) {
    const menu = document.createElement('div')
    menu.className = 'ui-menu'
    menu.setAttribute('role', 'menu')
    menu.hidden = true
    const btn = this.addSegment({ html, label, onClick: () => {
      const open = menu.hidden
      this.closeAll()
      if (!open) return
      menu.replaceChildren(...items().map(it => {
        const b = document.createElement('button')
        b.type = 'button'
        b.textContent = it.label
        b.setAttribute('role', it.checked === undefined ? 'menuitem' : 'menuitemradio')
        if (it.checked !== undefined) b.setAttribute('aria-checked', String(it.checked))
        b.addEventListener('click', () => { this.closeAll(); it.onClick() })
        return b
      }))
      menu.hidden = false
      btn.setAttribute('aria-expanded', 'true')
    } })
    btn.setAttribute('aria-haspopup', 'menu')
    btn.setAttribute('aria-expanded', 'false')
    this.el.appendChild(menu)
    this._menus = [...(this._menus || []), { btn, menu }]
    return btn
  }

  closeAll() {
    for (const { btn, menu } of this._menus || []) { menu.hidden = true; btn.setAttribute('aria-expanded', 'false') }
    if (this.folded) this.rail?.classList.add('folded')
  }

  _buildRail() {
    this.rail = document.createElement('div')
    this.rail.className = `ui-rail${this.folded ? ' folded' : ''}`
    this.rail.setAttribute('role', 'group')
    this.rail.setAttribute('aria-label', t('Modus'))
    for (const m of SCAN_MODES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.mode = m.key
      b.style.setProperty('--m', `var(--ui-${m.key})`)
      b.innerHTML = `${icon(m.icon, 20)}<span></span>`
      b.querySelector('span').textContent = t(m.label)
      b.addEventListener('click', () => {
        if (this.rail.classList.contains('folded')) { this.rail.classList.remove('folded'); return }
        this.filters.setMode(m.key)
        this.closeAll()
      })
      this.rail.appendChild(b)
    }
    this.el.appendChild(this.rail)
    this._offFilters = this.filters.onChange(() => this._sync())
    this._sync()
  }

  _sync() {
    const mode = this.filters.getMode() || ALL
    this.el.style.setProperty('--ui-accent', `var(--ui-${mode})`)
    for (const b of this.rail.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode))
  }

  destroy() {
    document.removeEventListener('pointerdown', this._onOutside, true)
    this._offFilters?.()
    this.el.remove()
  }
}
