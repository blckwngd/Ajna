// pocketWatch — decides what the pocket mode announces. Pure: objects, position
// and clock come in, announcements come out.
//
// TWO KINDS:
//   danger  an enemy whose attack range the player is in
//   new     something came close that was not close before
//
// QUIET BY DESIGN. Whoever walks through a town passes hundreds of objects, so:
//   • what is around when the mode starts is known, not new
//   • only the set range of the scanner counts, and things that stand still
//     must be really near (STILL_MAX_M) — aircraft and ships may be further
//   • between two "new" announcements lies a pause; what comes up meanwhile is
//     told together, and what is gone again by then is not told at all

import { reichweiteVon } from './aktionsReichweite.js'
import { courseOf } from './scanReadings.js'

export const STILL_MAX_M = 200
export const NEW_GAP_MS = 30_000
export const DANGER_GAP_MS = 10_000
/** The same enemy again only after this long. */
export const DANGER_REPEAT_MS = 300_000
/** Gone this long, an object counts as new when it returns. */
export const FORGET_MS = 600_000
/** After a start the servers still deliver; all of that is "already there". */
export const SETTLE_MS = 8_000
/** Created this recently: "appeared" instead of "nearby". */
const FRESH_MS = 120_000

const actionsOf = (o) => Array.isArray(o?.actions) && o.actions.length ? o.actions
  : Array.isArray(o?.state?.actions) ? o.state.actions : []

/** Range in which this object can fight, 0 = it is no living enemy. */
export function attackRangeOf(o) {
  if (String(o?.type || '').toLowerCase() !== 'enemy') return 0
  const hp = o.state?.hp
  if (hp && Number(hp.current ?? hp.ist) <= 0) return 0
  return reichweiteVon(actionsOf(o).find(a => a?.key === 'attack'))
}

/** How near an object must be to be worth a word. */
export const announceRangeM = (o, rangeM) => courseOf(o) === null ? Math.min(rangeM, STILL_MAX_M) : rangeM

const bornAt = (o) => Date.parse(String(o?.created || '').replace(' ', 'T'))

export class PocketWatch {
  constructor() { this.reset() }

  /** Start over: everything around counts as known (mode, range or server changed). */
  reset() {
    this._known = new Map()     // id → last time in range
    this._warned = new Map()    // id → last warning
    this._waiting = new Set()   // new ones held back by the pause
    this._settleUntil = null
    this._newAt = this._dangerAt = -Infinity
  }

  /**
   * @param {{entries: Array<{o:object,d:number}>, rangeM:number, now?:number}} p
   *        entries: visible objects with their distance, any order
   * @returns {Array<{kind:'danger', o:object, d:number} |
   *                 {kind:'new', o:object, d:number, fresh:boolean} |
   *                 {kind:'new', count:number}>}
   */
  update({ entries, rangeM, now = Date.now() }) {
    if (this._settleUntil === null) {
      if (!entries.length) return []   // nothing loaded yet
      this._settleUntil = now + SETTLE_MS
    }
    const settling = now < this._settleUntil
    const out = []
    const near = new Map()
    let threat = null

    for (const e of entries) {
      const attackM = attackRangeOf(e.o)
      if (attackM && e.d <= attackM) {
        near.set(e.o.id, e)
        const warned = this._warned.get(e.o.id) ?? -Infinity
        if (now - warned >= DANGER_REPEAT_MS && (!threat || e.d < threat.d)) threat = e
      } else if (e.d <= announceRangeM(e.o, rangeM)) near.set(e.o.id, e)
    }

    if (threat && now - this._dangerAt >= DANGER_GAP_MS) {
      this._dangerAt = now
      this._warned.set(threat.o.id, now)
      this._waiting.delete(threat.o.id)
      this._known.set(threat.o.id, now)
      out.push({ kind: 'danger', o: threat.o, d: threat.d })
    }

    for (const id of near.keys()) {
      if (!settling && !this._known.has(id)) this._waiting.add(id)
      this._known.set(id, now)
    }
    for (const [id, at] of this._known) if (now - at > FORGET_MS) this._known.delete(id)
    for (const [id, at] of this._warned) if (now - at > DANGER_REPEAT_MS) this._warned.delete(id)
    for (const id of this._waiting) if (!near.has(id)) this._waiting.delete(id)

    // A warning stands alone; the rest waits for the next round.
    if (out.length || !this._waiting.size || now - this._newAt < NEW_GAP_MS) return out
    this._newAt = now
    const found = [...this._waiting].map(id => near.get(id))
    this._waiting.clear()
    if (found.length > 1) out.push({ kind: 'new', count: found.length })
    else {
      const born = bornAt(found[0].o)
      out.push({ kind: 'new', ...found[0], fresh: now - born < FRESH_MS })
    }
    return out
  }
}
