// MobileAnchorWriter — "Mobil ohne Telemetrie" (docs/marker.md, step 5): while
// an object with anchor mode "mobile" is drawn at its detected pose, the
// observer writes that pose to the world. Throttled, only on change, and
// backing off when the server refuses (no `move` right).
//
// Telemetry freshness (an agent writing the robot's own pose) is not yet
// evaluated: whoever sees the tag writes. That is the open point of step 5.

const WRITE_EVERY_MS = 1000
const MIN_MOVE_M = 0.05
const MIN_TURN_DEG = 3
const BACKOFF_MS = 60000

export class MobileAnchorWriter {
  /**
   * @param {{geo:object, manager:object, lock:object, getObject:(id:string)=>object|null,
   *          getRecord:(id:string)=>object|null, anchorOf:(rec:object)=>object|null}} o
   */
  constructor({ geo, manager, lock, getObject, getRecord, anchorOf }) {
    this.geo = geo; this.manager = manager; this.lock = lock
    this.getObject = getObject; this.getRecord = getRecord; this.anchorOf = anchorOf
    this.enabled = true
    this._last = new Map()      // id → { lat, lon, heading, at }
    this._backoff = new Map()   // id → until
    this._inflight = new Set()
    this.writes = 0
  }

  /** Per frame. */
  update(now = performance.now()) {
    if (!this.enabled || !this.geo?.origin) return
    for (const id of this.lock.lockedIds?.() || []) {
      if (this._inflight.has(id)) continue
      if ((this._backoff.get(id) || 0) > now) continue
      const rec = this.getRecord(id)
      const a = rec ? this.anchorOf(rec) : null
      if (!a || a.mode !== 'mobile') continue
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
      Promise.resolve(this.manager.updateObject(id, { lat: w.lat, lon: w.lon, altitude: alt, heading }))
        .then(() => { this.writes++ })
        .catch(err => {
          const status = err?.status || err?.response?.status
          console.warn(`[anchor] Lage von ${id} nicht geschrieben (${status || err?.message || err}) — ${BACKOFF_MS / 1000} s Pause`)
          this._backoff.set(id, performance.now() + BACKOFF_MS)
        })
        .finally(() => this._inflight.delete(id))
    }
  }
}
