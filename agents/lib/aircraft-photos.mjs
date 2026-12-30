// aircraft-photos — a thumbnail of the very aircraft, from airport-data.com.
//
// Their API is made for this (https://airport-data.com/api/doc). The pictures
// belong to the photographers: only the thumbnail is shown, never stored, and
// always with the name and a link to the original.

const URL_BASE = 'https://airport-data.com/api/ac_thumb.json'
const DAY = 24 * 3600_000
const MAX_ENTRIES = 2000
const HOST = /^https:\/\/([\w-]+\.)?airport-data\.com\/[^\s"'<>]+$/i

/** First usable picture of an answer, as the fields the object carries. */
export function photoFrom(data) {
  const p = Array.isArray(data?.data) ? data.data.find(x => HOST.test(x?.image) && HOST.test(x?.link)) : null
  return p ? { photo: p.image, photo_by: String(p.photographer || '').trim().slice(0, 60) || null, photo_link: p.link } : null
}

/**
 * Looks pictures up one after the other, so a full sky does not flood the
 * service. `get()` answers at once with what is known and queues the rest.
 */
export function aircraftPhotos({ fetchFn = fetch, now = Date.now, gapMs = 2000, userAgent = 'ajna-adsb-bridge/1.0' } = {}) {
  const known = new Map()      // icao24 → { until, photo|null }
  const queue = new Set()
  let busy = false, current = null

  async function lookUp(icao) {
    const r = await fetchFn(`${URL_BASE}?m=${icao.toUpperCase()}&n=1`, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(15_000) })
    if (r.status === 429 || r.status >= 500) return 5 * 60_000      // later, nothing learned
    known.set(icao, { until: now() + DAY, photo: r.ok ? photoFrom(await r.json()) : null })
    if (known.size > MAX_ENTRIES) known.delete(known.keys().next().value)
    return gapMs
  }

  async function work() {
    if (busy) return
    busy = true
    while (queue.size) {
      const icao = queue.values().next().value
      queue.delete(icao)
      current = icao
      const wait = await lookUp(icao).catch(() => 60_000)
      current = null
      await new Promise(done => setTimeout(done, wait).unref?.())
    }
    busy = false
  }

  return {
    get(icao) {
      if (!/^[0-9a-f]{6}$/i.test(icao || '')) return null
      const hit = known.get(icao)
      if (icao !== current && (!hit || hit.until < now())) { queue.add(icao); work() }
      return hit?.photo || null
    },
    /** Forget waiting aircraft that already left. */
    keepOnly(icaos) { for (const i of queue) if (!icaos.has(i)) queue.delete(i) },
  }
}
