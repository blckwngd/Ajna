// MapCard — the card at the lower edge of the map for the tapped object. Same
// read-out as in the scanner (TargetPanel); the map bundle only says which
// object was tapped.

import { TargetPanel } from './TargetPanel.js'
import { bearingDeg } from './scanReadings.js'
import { wgs84ToEnu } from './geoMath.js'
import { ALL } from './scanModes.js'

/** The map bundle marks the marker of the selected object. */
export const SELECTION_EVENT = 'ajna:map-selection'
const REFRESH_MS = 1000

export class MapCard {
  /**
   * @param {{parent:HTMLElement, ajna:object, actions:object, filters:object|null,
   *          getPosition:() => object|null, onScan:Function, onMore:Function, onEdit:Function}} o
   */
  constructor({ parent, ajna, actions, filters, getPosition, onScan, onMore, onEdit }) {
    Object.assign(this, { ajna, filters, getPosition })
    this.el = document.createElement('div')
    this.el.className = 'ui-map-card'
    this.el.hidden = true
    const target = document.createElement('div')
    target.setAttribute('aria-live', 'polite')
    this.el.appendChild(target)
    parent.appendChild(this.el)
    this.panel = new TargetPanel({ ajna, container: target, actions, filters, onScan, onMore, onEdit, onRelease: () => this.clear() })
    this._id = null
  }

  show(rec) {
    if (!rec?.id) return
    this._id = rec.id
    this.el.hidden = false
    this.el.style.setProperty('--ui-accent', `var(--ui-${this.filters?.modeOf?.(rec) || ALL})`)
    this._refresh()
    this._timer ??= setInterval(() => this._refresh(), REFRESH_MS)
    this._announce()
  }

  clear() {
    if (!this._id) return
    this._id = null
    this.el.hidden = true
    clearInterval(this._timer)
    this._timer = null
    this._announce()
  }

  _announce() { window.dispatchEvent(new CustomEvent(SELECTION_EVENT, { detail: this._id })) }

  _refresh() {
    const rec = this.ajna.getObjectById?.(this._id)
    // Gone, picked up or hidden by the mode: the marker is no longer there.
    if (!rec || rec.carried_by || (this.filters?.matches && !this.filters.matches(rec))) { this.clear(); return }
    const pos = this.getPosition()
    const known = pos && Number.isFinite(pos.lat) && pos.source !== 'last'
    const e = known ? wgs84ToEnu(pos, rec.lat, rec.lon, 0) : null
    this.panel.show(rec, { locked: true, distanceM: e ? Math.hypot(e.E, e.N) : NaN, bearing: e ? bearingDeg(pos, rec) : NaN })
  }

  destroy() { this.clear(); this.el.remove() }
}
