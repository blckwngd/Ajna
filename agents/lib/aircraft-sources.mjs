// aircraft-sources — which public aircraft feed the ADS-B bridge asks next.
//
// The free feeds change their limits without notice: adsb.lol allows 500
// requests a day per address since 2026, airplanes.live wants a key. So the
// bridge holds a list and moves on when one refuses.

const MINUTE = 60_000, HOUR = 60 * MINUTE

/** Feeds with the shared v2 format: point and radius in nautical miles. */
export const V2_SOURCES = {
  adsbfi:        { label: 'adsb.fi',        url: (lat, lon, nm) => `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${nm}` },
  adsblol:       { label: 'adsb.lol',       url: (lat, lon, nm) => `https://api.adsb.lol/v2/point/${lat}/${lon}/${nm}` },
  airplaneslive: { label: 'airplanes.live', url: (lat, lon, nm) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${nm}` },
}

/** The answer of a v2 feed. adsb.fi says `aircraft` and seconds, the others `ac` and milliseconds. */
export function readV2(data) {
  const list = Array.isArray(data?.ac) ? data.ac : Array.isArray(data?.aircraft) ? data.aircraft : []
  const now = Number(data?.now)
  return { list, nowMs: !(now > 0) ? Date.now() : now < 1e11 ? now * 1000 : now }
}

/** How long to leave a feed alone after it refused, in ms. */
export function pauseFor(status, headers) {
  const seconds = (name) => { const n = parseInt(headers?.get?.(name) ?? '', 10); return n > 0 ? n * 1000 : 0 }
  if (status === 429) {
    const spent = headers?.get?.('x-ratelimit-remaining')
    return Math.min(24 * HOUR, seconds('retry-after') || (spent != null && Number(spent) === 0 && seconds('x-ratelimit-reset')) || MINUTE)
  }
  return status === 401 || status === 403 ? 6 * HOUR : MINUTE
}

/** Ordered list of feeds; `current()` is the first one that is not paused. */
export function sourceChain(keys, now = Date.now) {
  const pausedUntil = new Map()
  return {
    current: () => keys.find(k => (pausedUntil.get(k) || 0) <= now()) || null,
    pause: (key, ms) => { pausedUntil.set(key, now() + ms) },
  }
}
