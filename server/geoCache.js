// server/geoCache.js — in-memory cache for geo answers, bounded by SIZE.
//
// Counting entries is not enough: the director plans routes for roaming
// figures, so nearly every key is new and a single answer ranges from a few
// hundred bytes to a megabyte. 350–385 entries filled the 96 MB heap of the
// API process long before the former limit of 500 was reached. Expired entries
// were only dropped when exactly the same key was asked for again, so 85–90 %
// of the memory held dead data.
//
// Expired entries stay on disk (see geo.js), where they serve as a fallback
// when Overpass is down.

/**
 * Heap bytes per character of JSON. Measured with 731 real answers taken from
 * two crashes: 32.3 M characters of JSON occupied 78 MB of heap (factor 2.5).
 */
export const HEAP_PER_JSON_CHAR = 2.6

export class GeoMemoryCache {
  /**
   * @param {{ maxBytes: number, ttlMs: number, now?: () => number }} opts
   *   maxBytes is the estimated heap budget for all entries together.
   */
  constructor({ maxBytes, ttlMs, now = Date.now }) {
    this.maxBytes = maxBytes
    this.ttlMs = ttlMs
    this.now = now
    this.bytes = 0
    this.map = new Map()   // key → { ts, payload, bytes }, least recently used first
  }

  get size() { return this.map.size }

  /** Fresh payload or null. A hit moves the entry to the young end. */
  get(key) {
    const entry = this.map.get(key)
    if (!entry) return null
    if (this._expired(entry)) { this.delete(key); return null }
    this.map.delete(key)
    this.map.set(key, entry)
    return entry.payload
  }

  /**
   * @param {{ ts: number, payload: object }} entry
   * @param {number} jsonLength length of the entry as JSON, used as its weight
   */
  set(key, { ts, payload }, jsonLength) {
    this.delete(key)
    const entry = { ts, payload, bytes: Math.ceil(jsonLength * HEAP_PER_JSON_CHAR) }
    // An answer larger than the whole budget would evict everything else and
    // still not fit. It remains available from disk.
    if (entry.bytes > this.maxBytes || this._expired(entry)) return
    this.map.set(key, entry)
    this.bytes += entry.bytes
    if (this.bytes > this.maxBytes) this.prune()
    for (const oldest of this.map.keys()) {
      if (this.bytes <= this.maxBytes) break
      this.delete(oldest)
    }
  }

  delete(key) {
    const entry = this.map.get(key)
    if (!entry) return
    this.map.delete(key)
    this.bytes -= entry.bytes
  }

  /** Drops everything that has expired. */
  prune() {
    for (const [key, entry] of this.map) if (this._expired(entry)) this.delete(key)
  }

  /** All fresh entries as [key, payload]. */
  *fresh() {
    for (const [key, entry] of this.map) if (!this._expired(entry)) yield [key, entry.payload]
  }

  _expired(entry) { return (this.now() - entry.ts) > this.ttlMs }
}
