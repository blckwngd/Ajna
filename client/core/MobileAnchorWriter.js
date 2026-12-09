// MobileAnchorWriter — "Mobil ohne Telemetrie" (docs/marker.md, step 5): while
// an object with anchor mode "mobile" is drawn at its detected pose, the
// observer writes that pose to the world. Throttled, only on change, and
// backing off when the server refuses (no `move` right).
//
// Telemetry: when the record changes without us having written it (an agent
// publishing the robot's own pose, or another observer), that writer wins —
// we stop writing for TELEMETRY_FRESH_MS after each foreign change, and
// `telemetryFresh(id)` tells the tracker that the tag may serve as a fixed
// reference meanwhile ("Mobil mit Telemetrie", docs/marker.md).

const WRITE_EVERY_MS = 1000
const MIN_MOVE_M = 0.05
const MIN_TURN_DEG = 3
const BACKOFF_MS = 60000
const TELEMETRY_FRESH_MS = 10000   // a foreign write keeps the observer quiet this long
const OWN_WINDOW_MS = 3000         // record changes this soon after our own write are ours
const TRUSTED_GPS_M = 25           // observer position counts as known below this GPS accuracy
const TRUSTED_SNAP_MS = 10000      // … or this soon after a fixed tag placed the player

export class MobileAnchorWriter {
  /**
   * @param {{geo:object, manager:object, lock:object, getObject:(id:string)=>object|null,
   *          getRecord:(id:string)=>object|null, anchorOf:(rec:object)=>object|null}} o
   */
  constructor({ geo, manager, lock, getObject, getRecord, anchorOf, getGpsAccuracyM = null, getLastFixedSnapAt = null }) {
    this.geo = geo; this.manager = manager; this.lock = lock
    this.getObject = getObject; this.getRecord = getRecord; this.anchorOf = anchorOf
    this.getGpsAccuracyM = getGpsAccuracyM        // () => metres, or null
    this.getLastFixedSnapAt = getLastFixedSnapAt  // () => performance.now() of the last fixed-tag snap
    this.untrusted = 0          // writes skipped because the observer's own position is not known well enough
    this._untrustedWarned = false
    this.enabled = true
    this._last = new Map()      // id → { lat, lon, heading, at }
    this._backoff = new Map()   // id → until
    this._inflight = new Set()
    this._seen = new Map()      // id → { updated, ownAt, foreignUntil }
    this.writes = 0
    this.deferred = 0           // writes skipped because someone else is writing
    this.now = () => performance.now()
  }

  /** Did someone else write this object's record recently (agent telemetry, other observer)? */
  telemetryFresh(id, now = this.now()) {
    const st = this._seen.get(id)
    return !!st && (st.foreignUntil || 0) > now
  }

  /** Track the record's `updated`; a change outside our own write window is foreign. */
  _noteRecord(id, rec, now) {
    const upd = rec?.updated || ''
    let st = this._seen.get(id)
    if (!st) { st = { updated: upd, ownAt: 0, foreignUntil: 0 }; this._seen.set(id, st); return st }
    if (upd !== st.updated) {
      st.updated = upd
      if (now - st.ownAt > OWN_WINDOW_MS) st.foreignUntil = now + TELEMETRY_FRESH_MS
    }
    return st
  }

  /**
   * Is the observer's own position good enough to derive an object's from it?
   * The written pose is observer position + relative vector: with indoor GPS at
   * 100 m "accuracy" the player drifted 300 m and a mobile object would have
   * walked along (09.12.2026). Trusted: a decent GPS fix, or a fixed tag that
   * placed the player a moment ago (the intended setup — a fixed reference next
   * to the mobile object).
   */
  observerTrusted(now = this.now()) {
    let acc = null, snapAt = 0
    try { acc = this.getGpsAccuracyM?.() } catch {}
    try { snapAt = this.getLastFixedSnapAt?.() || 0 } catch {}
    if (snapAt && now - snapAt < TRUSTED_SNAP_MS) return true
    if (!this.getGpsAccuracyM) return true          // nobody measures → old behaviour
    return Number.isFinite(acc) && acc <= TRUSTED_GPS_M
  }

  /** Per frame. */
  update(now = this.now()) {
    if (!this.enabled || !this.geo?.origin) return
    const locked = this.lock.lockedIds?.() || []
    if (locked.length && !this.observerTrusted(now)) {
      this.untrusted++
      if (!this._untrustedWarned) { this._untrustedWarned = true; console.warn('[anchor] eigene Lage zu ungenau (GPS > 25 m, kein fixierter Tag) — mobile Objekte werden nicht geschrieben') }
      return
    }
    this._untrustedWarned = false
    for (const id of locked) {
      if (this._inflight.has(id)) continue
      if ((this._backoff.get(id) || 0) > now) continue
      const rec = this.getRecord(id)
      const a = rec ? this.anchorOf(rec) : null
      if (!a || a.mode !== 'mobile') continue
      const st = this._noteRecord(id, rec, now)
      if (st.foreignUntil > now) { this.deferred++; continue }
      const last = this._last.get(id)
      if (last && now - last.at < WRITE_EVERY_MS) continue
      const go = this.getObject(id)
      const root = go?.root
      if (!root) continue
      const p = root.position
      const w = this.geo.toWorld(p.x, 0, p.z)
      if (!Number.isFinite(w.lat) || !Number.isFinite(w.lon)) continue
      const yaw = root.rotationQuaternion ? root.rotationQuaternion.toEulerAngles().y : root.rotation.y
      const heading = ((-yaw * 180 / Math.PI) % 360 + 360) % 360
      if (last) {
        const dLat = (w.lat - last.lat) * 111320, dLon = (w.lon - last.lon) * 111320 * Math.cos(w.lat * Math.PI / 180)
        let dh = Math.abs(heading - last.heading); if (dh > 180) dh = 360 - dh
        if (Math.hypot(dLat, dLon) < MIN_MOVE_M && dh < MIN_TURN_DEG) { last.at = now; continue }
      }
      const alt = p.y - (this.geo.terrainHeightAt?.(w.lat, w.lon) || 0)
      this._last.set(id, { lat: w.lat, lon: w.lon, heading, at: now })
      this._inflight.add(id)
      st.ownAt = now
      Promise.resolve(this.manager.updateObject(id, { lat: w.lat, lon: w.lon, altitude: alt, heading }))
        .then((res) => { this.writes++; st.ownAt = this.now(); if (res?.updated) st.updated = res.updated })
        .catch(err => {
          const status = err?.status || err?.response?.status
          console.warn(`[anchor] Lage von ${id} nicht geschrieben (${status || err?.message || err}) — ${BACKOFF_MS / 1000} s Pause`)
          this._backoff.set(id, this.now() + BACKOFF_MS)
        })
        .finally(() => this._inflight.delete(id))
    }
  }
}
