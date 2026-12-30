// PocketMode — the phone stays in the pocket and reports by vibration and
// voice what comes near. WHAT is worth a word decides pocketWatch.js; this file
// feeds it and speaks.
//
// Screen off: the native plugin (PocketPlugin.java) keeps location and CPU
// alive, and the fixes arriving from there drive the checks — timers of a
// hidden page are throttled. Music pauses for an announcement and goes on
// afterwards; in a plain browser other apps cannot be paused, it speaks over.
//
// Not remembered across restarts: a location service nobody switched on
// today would only cost battery.

import { t, sprache } from './i18n.js'
import { PocketWatch } from './pocketWatch.js'
import { nearbyObjects, distM } from './nearbyStatus.js'
import { PRESENCE_TYPE } from './PresenceService.js'

const KEY_VOICE = 'ajna.pocket.voice'
const CHECK_MS = 2000
/** A fix this vague cannot say what is near. */
const MAX_ACCURACY_M = 100
/** Moved this far between two checks: the first real fix, not a walk. */
const JUMP_M = 300
const TTS_LANG = { de: 'de-DE', en: 'en-US' }

const WHAT = {
  npc: 'Eine Figur', enemy: 'Ein Gegner', dragon: 'Ein Drache', animal: 'Ein Tier',
  item: 'Ein Gegenstand', diamond: 'Ein Diamant', chest: 'Eine Truhe', hint: 'Ein Hinweis',
  call: 'Ein Auftrag', ship: 'Ein Schiff', aircraft: 'Ein Flugzeug', poi: 'Ein interessanter Ort',
  mast: 'Ein Mast', wifi: 'Ein WLAN', robot: 'Ein Roboter', [PRESENCE_TYPE]: 'Ein Mitspieler',
}

/** Rounded to what one can do with it while walking. */
export function spokenDistance(m) {
  if (m >= 1000) return t('{n} Kilometer', { n: Math.round(m / 1000) })
  const step = m < 100 ? 10 : 50
  return t('{n} Meter', { n: Math.max(step, Math.round(m / step) * step) })
}

/** One announcement as a sentence. */
export function announcementText(a) {
  if (a.kind === 'danger') return t('Ein Gegner befindet sich in Angriffsreichweite.')
  if (a.count) return t('{n} neue Objekte in der Nähe.', { n: a.count })
  const own = typeof a.o.state?.label === 'string' ? a.o.state.label.trim() : ''
  const what = own || t(WHAT[String(a.o.type || '').toLowerCase()] || 'Ein neues Objekt')
  const sentence = a.fresh ? t('{what} ist aufgetaucht.', { what }) : t('{what} in der Nähe.', { what })
  return `${sentence} ${spokenDistance(a.d)}.`
}

/** The native plugin, null in a browser. */
async function nativePlugin() {
  try {
    const { Capacitor, registerPlugin } = await import('@capacitor/core')
    if (!Capacitor?.isNativePlatform?.() || !Capacitor.isPluginAvailable('Pocket')) return null
    // Wrapped: a plugin proxy answers every property, `then` included, so
    // resolving a promise with it directly would never finish.
    return { plugin: registerPlugin('Pocket') }
  } catch { return null }
}

export class PocketMode {
  /**
   * @param {object} o
   * @param {object} o.ajna
   * @param {object} o.positionSource          FusedPositionSource
   * @param {object|null} o.filters            shared AgentFilters (mode and own selection)
   * @param {() => number} o.getRangeM         set range of the scanner
   * @param {(event:string, type?:string) => void} o.vibrate
   * @param {(text:string) => void} [o.log]
   * @param {() => void} [o.onTick]            keeps other background duties going
   */
  constructor({ ajna, positionSource, filters = null, getRangeM, vibrate, log = null, onTick = null }) {
    Object.assign(this, { ajna, positionSource, filters, getRangeM, vibrate, log, onTick })
    this.active = false
    this._watch = new PocketWatch()
    this._listeners = new Set()
    this._offs = []
    this._checkedAt = -Infinity
  }

  static voiceOn() { try { return localStorage.getItem(KEY_VOICE) !== '0' } catch { return true } }
  static setVoice(on) { try { localStorage.setItem(KEY_VOICE, on ? '1' : '0') } catch {} }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn) }

  /** @returns {Promise<boolean>} whether the mode is on now; throws if the phone refuses */
  async setActive(on) {
    if (on === this.active || this._switching) return this.active
    this._switching = true
    try {
      this._native ??= (await nativePlugin())?.plugin || null
      await this._native?.setActive({ enabled: on })
      this.active = on
      if (on) this._start()
      else this._stop()
    } finally { this._switching = false }
    for (const fn of this._listeners) { try { fn(this.active) } catch {} }
    if (on) this._say(t('Hosentaschen-Modus an.'))
    return this.active
  }

  _start() {
    this._reset()
    const check = () => this.check()
    this._offs = [
      this.positionSource?.onPosition?.(check),
      this.ajna.onObjectsChanged?.(check),
      this.filters?.onChange?.(() => { if (this._mode !== this.filters.getMode?.()) this._reset() }),
      this.ajna.onServersChanged?.(() => this._serversChanged()),
    ].filter(Boolean)
    this._servers = this._connected()
  }

  _stop() {
    for (const off of this._offs) { try { off() } catch {} }
    this._offs = []
  }

  _reset() {
    this._watch.reset()
    this._rangeM = this.getRangeM()
    this._mode = this.filters?.getMode?.()
    this._pos = null
    this._checkedAt = -Infinity
  }

  _connected() { return (this.ajna.getServers?.() || []).filter(s => s.isConnected).map(s => s.id).join() }

  /** A server that joins brings its whole world — that is not news. */
  _serversChanged() {
    const now = this._connected()
    if (now === this._servers) return
    this._servers = now
    this._reset()
  }

  check(now = Date.now()) {
    if (!this.active || now - this._checkedAt < CHECK_MS) return
    this._checkedAt = now
    try { this.onTick?.() } catch {}
    const pos = this.positionSource?.getWorldPosition?.()
    if (!pos || pos.source === 'last' || pos.accuracy > MAX_ACCURACY_M) return
    const jumped = this._pos && distM(this._pos.lat, this._pos.lon, pos.lat, pos.lon) > JUMP_M
    if (jumped || this.getRangeM() !== this._rangeM) { this._reset(); this._checkedAt = now }
    this._pos = { lat: pos.lat, lon: pos.lon }
    const entries = nearbyObjects({
      objects: this.ajna.getObjectList?.() || [], pos, filters: this.filters, now,
      radiusM: Infinity, selfId: (o) => this.ajna.isOwn?.(o),
    })
    for (const a of this._watch.update({ entries, rangeM: this._rangeM, now })) this._announce(a)
  }

  _announce(a) {
    this.vibrate(a.kind === 'danger' ? 'danger' : 'nearby', a.o?.type)
    const text = announcementText(a)
    try { this.log?.(text) } catch {}
    this._say(text)
  }

  async _say(text) {
    if (!PocketMode.voiceOn()) return
    const lang = TTS_LANG[sprache()] || TTS_LANG.de
    try {
      if (this._native) { await this._native.announce({ text, lang }); return }
      const u = new SpeechSynthesisUtterance(text)
      u.lang = lang
      window.speechSynthesis.speak(u)
    } catch (e) { console.warn('[pocket] speech:', e?.message || e) }
  }
}
