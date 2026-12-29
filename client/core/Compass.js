// Kompass — EIN Kurs für alle Ansichten.
//
// WARUM ES DAS BRAUCHT
//
// Die Blickrichtung lag bisher an drei Orten und nirgends greifbar:
//
//   • `MapGpsControl` hörte selbst auf `deviceorientation` — aber nur, solange
//     die große Karte offen war, und behielt den Wert für sich.
//   • Die 3D-Ansicht leitete ihn aus der Kamera ab — nur dort verfügbar.
//   • `window.ajnaHeadingRad` wurde an zwei Stellen GELESEN (Anwesenheit,
//     Minimap) und an keiner einzigen gesetzt. Ein toter Wert, der stumm
//     `null` lieferte.
//
// Folge: Im Objekte-Reiter gab es überhaupt keine Richtung, und die Minimap
// konnte sich nicht drehen. Deshalb hier eine gemeinsame Quelle, die in JEDER
// Ansicht läuft.
//
// GETEILTER ZUSTAND AN `window`: Ajna wird in vier Bündel gepackt, jedes
// bekommt seine eigene Modulinstanz. Ein Kompass je Bündel hieße: mehrfach
// dieselben Sensor-Ereignisse abonnieren und trotzdem verschiedene Werte
// halten. Dasselbe Muster wie bei `window.ajnaLog` und `window.__ajnaI18n`.
//
// GLÄTTUNG: Rohwerte springen um mehrere Grad. Geglättet wird auf dem
// EINHEITSKREIS (Sinus/Kosinus gemittelt), nicht auf der Zahl — sonst liefe
// der Mittelwert beim Überschreiten von 360° einmal quer über die Karte.
//
// KALIBRIERUNG: `ajna.map.north_offset` ist derselbe Regler, den die große
// Karte schon benutzt. Der AR-Offset ist bewusst ein anderer — die AR-Kamera
// hört auf RELATIVE Ereignisse mit sitzungsabhängigem Nullpunkt, die beiden
// Kalibrierungen sind nicht übertragbar.

import { compassHeadingDeg } from './compassHeading.js'

const OFFSET_KEY = 'ajna.map.north_offset'
/** Gewicht des neuen Werts. Klein genug für Ruhe, groß genug fürs Mitgehen. */
const SMOOTHING = 0.25

const state = (() => {
  const g = (typeof window !== 'undefined' ? window : globalThis)
  if (!g.__ajnaCompass) {
    g.__ajnaCompass = { deg: null, t: 0, sin: 0, cos: 0, running: false, offset: 0, listeners: new Set() }
    try { g.__ajnaCompass.offset = parseFloat(localStorage.getItem(OFFSET_KEY)) || 0 } catch {}
  }
  return g.__ajnaCompass
})()

function onOrientation(ev) {
  const raw = compassHeadingDeg(ev)
  if (raw == null || !Number.isFinite(raw)) return
  const deg = ((raw + state.offset) % 360 + 360) % 360
  const r = deg * Math.PI / 180
  if (state.deg == null) {
    state.sin = Math.sin(r); state.cos = Math.cos(r)
  } else {
    state.sin += (Math.sin(r) - state.sin) * SMOOTHING
    state.cos += (Math.cos(r) - state.cos) * SMOOTHING
  }
  state.deg = ((Math.atan2(state.sin, state.cos) * 180 / Math.PI) % 360 + 360) % 360
  state.t = Date.now()
  // Für alle, die den Kurs nicht abfragen, sondern auf ihn warten.
  try { window.ajnaHeadingRad = state.deg * Math.PI / 180 } catch {}
  for (const h of state.listeners) { try { h(state.deg) } catch {} }
}

/**
 * Drop the heading when the page goes to the background: the phone may be
 * turned meanwhile, unnoticed. Age alone is no reason to drop it — Android only
 * reports CHANGES, so a phone at rest stays silent (measured on the phone,
 * 29.12.2026: no event in 10 s, but a fresh one about 0.1 s after resuming).
 */
function onVisibility() {
  if (document.visibilityState === 'hidden') state.deg = null
}

/**
 * Sensor abonnieren. Mehrfach aufzurufen ist harmlos — es hört genau einer.
 *
 * iOS verlangt für den Kompass eine Nutzergeste. Der Aufruf hier ist ein
 * Versuch ins Blaue; schlägt er fehl, holt ihn `unlockOnGesture()` beim
 * nächsten Tippen nach. Ohne das bliebe der Kompass auf iPhones dauerhaft
 * stumm, ohne dass irgendwo ein Fehler auftaucht.
 */
export function startCompass() {
  if (state.running) return
  state.running = true
  try { window.DeviceOrientationEvent?.requestPermission?.().catch(() => {}) } catch {}
  window.addEventListener('deviceorientationabsolute', onOrientation, true)
  window.addEventListener('deviceorientation', onOrientation, true)
  document.addEventListener('visibilitychange', onVisibility)
  unlockOnGesture()
}

/**
 * Die Erlaubnis bei der nächsten Berührung nachholen (iOS). Einmal, dann weg —
 * ein Zuhörer, der bei jedem Tippen nachfragt, wäre zudringlich.
 */
export function unlockOnGesture() {
  const D = window.DeviceOrientationEvent
  if (!D || typeof D.requestPermission !== 'function') return
  const once = () => {
    off()
    try { D.requestPermission().catch(() => {}) } catch {}
  }
  const off = () => {
    window.removeEventListener('pointerdown', once, true)
    window.removeEventListener('touchend', once, true)
  }
  window.addEventListener('pointerdown', once, true)
  window.addEventListener('touchend', once, true)
}

/**
 * Aktueller Kurs in Grad (0 = Nord, im Uhrzeigersinn) — oder `null`.
 *
 * `null` heißt: kein Sensor, keine Erlaubnis, oder seit der Rückkehr aus dem
 * Hintergrund kam noch kein Wert.
 * Wer das mit „Norden" verwechselt, dreht die Karte bei jedem Aussetzer nach
 * oben. Der Aufrufer muss den Fall behandeln.
 */
export function currentHeading() {
  return state.deg
}

/** Gibt es überhaupt je einen Wert gegeben? Für Hinweise in der Oberfläche. */
export const hasCompass = () => state.t > 0

/** Auf Änderungen hören. Gibt die Abmeldung zurück. */
export function onHeading(fn) {
  state.listeners.add(fn)
  return () => state.listeners.delete(fn)
}

/** Nordkorrektur setzen (dieselbe wie auf der großen Karte). */
export function setNorthOffset(degrees) {
  const g = Number(degrees) || 0
  state.offset = g
  try { localStorage.setItem(OFFSET_KEY, String(g)) } catch {}
}
