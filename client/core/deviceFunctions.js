// deviceFunctions — the one switch for everything that uses Bluetooth
// (Settings → Geräte → Geräte-Funktionen).
//
// Off: nothing is dialled or searched — the UWB tag, the wand, the aim watches.
// On: the remembered devices are searched at low duty by the native drivers
// (DeviceSearch.java) and connect when they come into range.
//
// Battery (02.12.2026): the auto-reconnect to a remembered but absent UWB tag
// kept the Bluetooth stack scanning 12 of 13 minutes — for every player who
// once paired a tag, on every start. Most players own no device at all, so the
// default is off; a device remembered before this switch existed keeps its
// behaviour (on) until the player decides.

export const DEVICES_KEY = 'ajna.devices.enabled'
export const DEVICES_EVENT = 'ajna:devices-enabled'
// Stores that mean "a device was paired before" — the migration default.
const REMEMBERED_KEYS = ['ajna.uwb.devices', 'ajna.aim.watches']

function remembered(storage) {
  return REMEMBERED_KEYS.some(k => {
    try {
      const v = JSON.parse(storage?.getItem(k) || 'null')
      return Array.isArray(v) ? v.length > 0 : !!v && typeof v === 'object' && Object.keys(v).length > 0
    } catch { return false }
  })
}

/** @returns {boolean} */
export function devicesEnabled(storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(DEVICES_KEY)
    if (v === '1') return true
    if (v === '0') return false
    return remembered(storage)
  } catch { return false }
}

/** Persists the decision and tells the hub and the aim session (`DEVICES_EVENT`, detail = on). */
export function setDevicesEnabled(on, storage = globalThis.localStorage, win = globalThis.window) {
  try { storage?.setItem(DEVICES_KEY, on ? '1' : '0') } catch {}
  try { win?.dispatchEvent?.(new CustomEvent(DEVICES_EVENT, { detail: !!on })) } catch {}
}
