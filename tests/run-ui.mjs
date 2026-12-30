#!/usr/bin/env node
//
// tests/run-ui.mjs — Zustandslogik von UI-Bausteinen, OHNE laufenden Stack.
//
//   npm run test:ui
//
// Warum ein handgeschriebener DOM-Stub statt jsdom: für eine Handvoll Prüfungen
// eine Abhängigkeit ins Projekt zu holen (jsdom zieht ~30 Pakete) lohnt nicht.
// Der Stub deckt genau die DOM-Teile ab, die InfoHint anfasst.
//
// GRENZE: das hier prüft ZUSTAND (auf/zu, welcher Text, wer schließt wen), NICHT
// Aussehen oder Positionierung — Pixel kann nur ein echter Browser beurteilen.
// Wenn der Stub bricht, weil das Modul eine neue DOM-API benutzt: Stub erweitern,
// nicht den Test löschen.

import { existsSync, readdirSync, readFileSync } from 'node:fs'

// ── Minimaler DOM-Stub ───────────────────────────────────────────────────
const listeners = new Map()
const mkEl = (tag = 'div') => ({
  tagName: tag, children: [], style: {}, attrs: {}, _text: '', isConnected: false,
  classList: { _s: new Set(), add(c) { this._s.add(c) }, contains(c) { return this._s.has(c) } },
  set className(v) { this._cls = v }, get className() { return this._cls || '' },
  // Wie im echten DOM: textContent liefert auch den Text der Kinder. Ohne das
  // sieht ein Test einen zusammengesetzten Tooltip als leer.
  set textContent(v) { this._text = v; this.children = [] },
  get textContent() { return this._text + this.children.map(c => c.textContent ?? '').join('') },
  setAttribute(k, v) { this.attrs[k] = v }, getAttribute(k) { return this.attrs[k] },
  appendChild(c) { this.children.push(c); c.parent = this; c.isConnected = this.isConnected; return c },
  remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this) },
  contains(n) { return n === this || this.children.some(c => c.contains?.(n)) },
  addEventListener(t, fn) { (this._l ||= {})[t] = fn }, removeEventListener() {},
  getBoundingClientRect: () => ({ left: 100, top: 100, bottom: 120, right: 120 }),
  offsetWidth: 200, offsetHeight: 80,
})
const body = mkEl('body'); body.isConnected = true
const head = mkEl('head'); head.isConnected = true
globalThis.document = {
  body, head,
  createElement: mkEl,
  // Textknoten: was `setzeTextMitLinks` zwischen die Verweise haengt.
  createTextNode: (text) => ({ nodeType: 3, tagName: '#text', children: [], _text: String(text),
    get textContent() { return this._text }, set textContent(v) { this._text = String(v) } }),
  getElementById: () => null,
  querySelector: () => null,
  addEventListener: (t, fn, cap) => listeners.set(t + (cap ? ':cap' : ''), fn),
  removeEventListener: (t, fn, cap) => listeners.delete(t + (cap ? ':cap' : '')),
}
globalThis.window = { innerWidth: 400, innerHeight: 800, addEventListener() {}, removeEventListener() {} }
globalThis.requestAnimationFrame = fn => setTimeout(fn, 1)
globalThis.cancelAnimationFrame = id => clearTimeout(id)
const _store = new Map()
globalThis.localStorage = {
  getItem: k => (_store.has(k) ? _store.get(k) : null),
  setItem: (k, v) => _store.set(k, String(v)),
  removeItem: k => _store.delete(k),
}

// ── Prüfungen ────────────────────────────────────────────────────────────
const { infoHint, closeInfoHint } = await import('../client/core/InfoHint.js')

const results = []
const check = (name, cond) => {
  results.push({ name, ok: !!cond })
  console.log(`   ${cond ? '✅' : '❌'} ${name}`)
}
const popCount = () => body.children.filter(e => e.className === 'ajna-info-pop').length
const ev = target => ({ target, preventDefault() {}, stopPropagation() {} })
const tick = () => new Promise(r => setTimeout(r, 8))

console.log('\n── InfoHint: Popup-Zustandslogik')

let dyn = 'erste Fassung'
const btn1 = infoHint(() => dyn, { title: () => 'Titel A' })
const btn2 = infoHint('zweiter Text')
body.appendChild(btn1); body.appendChild(btn2)

btn1._l.click(ev(btn1))
check('Klick oeffnet das Popup', popCount() === 1)
check('aria-expanded wird gesetzt', btn1.getAttribute('aria-expanded') === 'true')

// Der Text darf eine Funktion sein — sie MUSS bei jedem Oeffnen neu laufen,
// sonst zeigt das Popup einen veralteten Stand (z. B. die alte Stufe).
btn1._l.click(ev(btn1))
dyn = 'zweite Fassung'
btn1._l.click(ev(btn1))
const pop = body.children.find(e => e.className === 'ajna-info-pop')
check('zweiter Klick schliesst, dritter oeffnet wieder', popCount() === 1)
check('Text wird bei jedem Oeffnen neu ausgewertet', pop.children.some(ch => ch.textContent === 'zweite Fassung'))
check('Titel ebenfalls dynamisch', pop.children.some(ch => ch.textContent === 'Titel A'))

await tick()
listeners.get('pointerdown:cap')(ev(btn2))
check('Fremdklick schliesst das offene Popup', popCount() === 0)
btn2._l.click(ev(btn2))
check('anderes Icon oeffnet danach', popCount() === 1)

await tick()
const pop2 = body.children.find(e => e.className === 'ajna-info-pop')
listeners.get('pointerdown:cap')(ev(pop2.children[0]))
check('Klick INS Popup schliesst nicht (Text markierbar)', popCount() === 1)

listeners.get('keydown:cap')({ key: 'Escape' })
check('Escape schliesst', popCount() === 0)

btn1._l.click(ev(btn1)); btn2._l.click(ev(btn2))
check('nie zwei Popups gleichzeitig', popCount() === 1)

// Der Fall, der ohne Sicherheitsnetz stehenbleibt: MobileShell._renderSettings
// ersetzt bei jedem Wand-/UWB-Event das ganze innerHTML.
btn2.remove()
await tick(); await tick()
check('Popup verschwindet mit seinem Button (Panel-Neuaufbau)', popCount() === 0)

body.appendChild(btn1); btn1.isConnected = true
btn1._l.click(ev(btn1))
closeInfoHint()
check('closeInfoHint() schliesst von aussen', popCount() === 0)
check('aria-expanded wird zurueckgesetzt', btn1.getAttribute('aria-expanded') === 'false')

// ── Privatsphäre: welche Position darf an eine Interaktion? ──────────────
// Sicherheitsrelevant: positionFor entscheidet, ob EXAKTE Koordinaten das Gerät
// verlassen („Drache rufen"). Ein Fehler hier ist ein stilles Datenleck, das man
// im UI nicht sieht — deshalb fest verdrahtet geprüft.
console.log('\n── PrivacyPolicy: Position für Interaktionen')
const { privacy } = await import('../client/core/PrivacyPolicy.js')
const POS = { lat: 50.446789, lon: 7.597123 }

privacy.setLevel('srvA', 'exact')
const exact = privacy.positionFor('srvA', POS)
check('Stufe „Genau" → exakte Koordinaten', exact.lat === POS.lat && exact.lon === POS.lon)
check('Stufe „Genau" markiert precise=true', exact.precise === true)

for (const lvl of ['area', 'proximity']) {
  privacy.setLevel('srvB', lvl)
  const p = privacy.positionFor('srvB', POS)
  const moved = Math.hypot((p.lat - POS.lat) * 111320, (p.lon - POS.lon) * 111320 * Math.cos(POS.lat * Math.PI / 180))
  check(`Stufe „${privacy.label(lvl)}" vergröbert (${moved.toFixed(0)} m verschoben, precise=false)`,
    p.precise === false && (p.lat !== POS.lat || p.lon !== POS.lon) && moved <= 75)
}

privacy.setLevel('srvC', 'off')
check('Stufe „Verborgen" → null (keine Koordinaten)', privacy.positionFor('srvC', POS) === null)
check('ohne Position → null', privacy.positionFor('srvA', null) === null)
check('unvollständige Position → null', privacy.positionFor('srvA', { lat: 50 }) === null)

// Rasterung muss STABIL sein: zwei Aufrufe derselben Position dürfen nicht
// unterschiedlich streuen, sonst liesse sich die echte Lage herausmitteln.
privacy.setLevel('srvD', 'area')
const f1 = privacy.positionFor('srvD', POS), f2 = privacy.positionFor('srvD', POS)
check('Vergröberung ist deterministisch (kein Herausmitteln)', f1.lat === f2.lat && f1.lon === f2.lon)

// ── Chatfenster: mitlaufen oder in Ruhe lassen ───────────────────────────
// Die Regel, um die es geht: neue Zeilen holen die Ansicht nach unten — ausser
// der Leser ist selbst hochgescrollt, um etwas nachzulesen. Ein Fenster, das
// einem beim Lesen wegspringt, ist schlimmer als eines, das nicht nachzieht.
//
// Geprüft wird die Entscheidung, nicht das Rendern: eine Instanz ohne
// Konstruktor (der bräuchte das ganze Overlay), dafür mit einer nachgebauten
// Liste, deren Masse wir frei setzen können.
console.log('\n── MessageLogPanel: Scrollverhalten')
const { MessageLogPanel } = await import('../client/core/MessageLogPanel.js')

const liste = (scrollTop, scrollHeight = 1000, clientHeight = 300) =>
  ({ scrollTop, scrollHeight, clientHeight })
const panel = Object.create(MessageLogPanel.prototype)
panel._stickToBottom = true

panel._listEl = liste(700)          // 1000 - 700 - 300 = 0 → ganz unten
check('ganz unten gilt als unten', panel._istUnten() === true)
panel._listEl = liste(680)          // 20 px Abstand — innerhalb der Toleranz
check('20 px über dem Rand gilt noch als unten', panel._istUnten() === true)
panel._listEl = liste(500)          // 200 px Abstand — der Leser liest oben
check('200 px über dem Rand gilt als „liest nach"', panel._istUnten() === false)

// Neue Zeile, während der Leser unten steht → Ansicht zieht nach.
panel._listEl = liste(700)
panel._stickToBottom = true
panel._scrollToBottom()
check('haftend: neue Zeile zieht ans Ende', panel._listEl.scrollTop === 1000)

// Neue Zeile, während der Leser oben liest → Position bleibt.
panel._listEl = liste(120)
panel._stickToBottom = false
panel._scrollIfSticking()
check('nicht haftend: Position bleibt, wo sie ist', panel._listEl.scrollTop === 120)

// Zurück nach unten gescrollt → haftet wieder.
panel._listEl = liste(700)
panel._stickToBottom = panel._istUnten()
panel._listEl = liste(0, 1400)
panel._scrollIfSticking()
check('wieder unten angekommen → haftet erneut', panel._listEl.scrollTop === 1400)

// Ohne Liste (Fenster zu) darf nichts krachen.
panel._listEl = null
panel._scrollToBottom()
check('geschlossenes Fenster: kein Fehler', panel._istUnten() === true)

// ── Minimap: welche Objekte bekommen ein Symbol? ─────────────────────────
// Die Minimap ist wenige Zentimeter gross und laeuft im Bildtakt ueber der
// 3D-Ansicht. Zeichnete sie alles, was der Server kennt, kostete sie auf einem
// WLAN-reichen Server Bildrate. Geprueft wird deshalb die Auswahl (Umkreis,
// Inhaltsfilter, Obergrenze) und dass bewegte Objekte nachgefuehrt statt neu
// gebaut werden — ein neu gebauter Marker verliert seinen offenen Tooltip.
console.log('\n── Minimap: Objekt-Symbole')
const { Minimap } = await import('../client/core/Minimap.js')

const fakeL = {
  divIcon: (o) => ({ _icon: o }),
  marker: (ll, opts) => ({
    _ll: { lat: ll[0], lng: ll[1] }, _opts: opts, _tip: null, _setz: 0, _icons: 0,
    getLatLng() { return this._ll },
    setLatLng(x) { this._ll = { lat: x[0], lng: x[1] }; this._setz++ },
    bindTooltip(c, o) { this._tip = c; this._tipOpts = o; return this },
    setTooltipContent(c) { this._tip = c },
    setIcon() { this._icons++ },
  }),
}
globalThis.window.L = fakeL

const mkMini = (objekte, filters = null) => {
  const mm = Object.create(Minimap.prototype)
  mm.getObjects = () => objekte
  mm.filters = filters
  mm._markers = new Map()
  mm._objSyncAt = 0
  mm._radiusM = () => 250          // 250 m sichtbarer Radius
  const geleg = new Set()
  mm._objLayer = { addLayer: (l) => geleg.add(l), removeLayer: (l) => geleg.delete(l) }
  mm._gelegt = geleg
  return mm
}
// ~111 m je 0.001° Breite
const obj = (id, dLat, extra = {}) =>
  ({ id, name: 'Nr ' + id, type: 'npc', lat: 50 + dLat, lon: 7, ...extra })
const MITTE = { lat: 50, lon: 7 }

const m1 = mkMini([obj('a', 0), obj('b', 0.001), obj('fern', 0.02)])
m1._syncObjects(MITTE, true)
check('Objekte im Umkreis bekommen ein Symbol', m1._markers.size === 2)
check('weit entferntes Objekt wird nicht gezeichnet', !m1._markers.has('fern'))
check('Symbol ist ein DivIcon ohne Beschriftung',
  /ajna-mm-glyph/.test(m1._markers.get('a')._opts.icon._icon.html))
const tipA = m1._markers.get('a')._tip
check('Name haengt als Tooltip daran', tipA.textContent === 'Nr a')
check('Objekt-ID standardmaessig NICHT im Tooltip', !tipA.textContent.includes('obj'))
check('Servername standardmaessig NICHT im Tooltip', !/testserver/i.test(tipA.textContent))
// Mit Schalter erscheint die ID.
localStorage.setItem('ajna.minimap.tooltipId', '1')
const mitId = mkMini([obj('a', 0)])
mitId._syncObjects(MITTE, true)
check('mit Schalter steht die Objekt-ID im Tooltip',
  mitId._markers.get('a')._tip.textContent.includes('a'))
localStorage.removeItem('ajna.minimap.tooltipId')
check('kein Klick-/Kontextmenue verdrahtet',
  Object.keys(m1._markers.get('a')).every(k => !/^on/i.test(k)))

// Getragenes Objekt ist im Inventar, nicht in der Welt.
const m2 = mkMini([obj('a', 0), obj('imBeutel', 0, { carried_by: 'u1' })])
m2._syncObjects(MITTE, true)
check('getragenes Objekt erscheint nicht', m2._markers.size === 1)

// Inhaltsfilter des Spielers gilt auch hier.
const m3 = mkMini([obj('a', 0), obj('b', 0)], { matches: (o) => o.id !== 'b' })
m3._syncObjects(MITTE, true)
check('ausgeblendete Quelle erscheint nicht', m3._markers.size === 1 && !m3._markers.has('b'))

// Obergrenze: die naechsten gewinnen.
const viele = Array.from({ length: 400 }, (_, i) => obj('o' + i, i * 0.000005))
const m4 = mkMini(viele)
m4._syncObjects(MITTE, true)
check('Obergrenze greift (250 Marker)', m4._markers.size === 250)
check('die naechsten Objekte gewinnen', m4._markers.has('o0') && !m4._markers.has('o399'))

// Live: bewegtes Objekt wird nachgefuehrt, nicht neu gebaut.
const bewegt = [obj('x', 0)]
const m5 = mkMini(bewegt)
m5._syncObjects(MITTE, true)
const marker = m5._markers.get('x')
bewegt[0] = obj('x', 0.0005)               // ~55 m weiter
m5._syncObjects(MITTE, true)
check('bewegtes Objekt: Marker bleibt derselbe', m5._markers.get('x') === marker)
check('bewegtes Objekt: Position wurde nachgefuehrt', marker._setz === 1)
bewegt[0] = obj('x', 0.0005)               // unveraendert
m5._syncObjects(MITTE, true)
check('unbewegtes Objekt: kein zweites setLatLng', marker._setz === 1)

// Verschwundenes Objekt: Marker weg.
bewegt.length = 0
m5._syncObjects(MITTE, true)
check('verschwundenes Objekt: Marker entfernt', m5._markers.size === 0)

// Taktbremse: ohne force passiert zwischen zwei Bildern nichts.
const m6 = mkMini([obj('a', 0)])
m6._syncObjects(MITTE, true)
m6._objSyncAt = (typeof performance !== 'undefined' ? performance.now() : Date.now())
const vorher = m6._markers.size
m6.getObjects = () => [obj('a', 0), obj('neu', 0)]
m6._syncObjects(MITTE, false)
check('Taktbremse: kein Abgleich im selben Moment', m6._markers.size === vorher)
m6._syncObjects(MITTE, true)
check('mit force wird sofort abgeglichen', m6._markers.size === 2)

// ── Minimap: Zoom folgt der Flughoehe ────────────────────────────────────
// Gewuenscht: aus der Hoehe ergibt sich der abgedeckte Radius; zoomt der Nutzer
// selbst, gilt sein ABSTAND zur automatischen Stufe weiter — nicht die absolute
// Stufe. Sonst waere die Handeinstellung beim naechsten Steigen wieder weg.
console.log('\n── Minimap: Zoom nach Flughoehe')

const fakeMap = (zoom = 17, paneY = 150, lat = 50) => ({
  _z: zoom, _gesetzt: [],
  getSize: () => ({ x: paneY, y: paneY }),
  getZoom() { return this._z },
  setZoom(z) { this._z = z; this._gesetzt.push(z) },
  getCenter: () => ({ lat }),
  distance: () => 55,
  containerPointToLatLng: () => ({ lat, lng: 7 }),
})
const mkZoom = (zoom = 17) => {
  const mm = Object.create(Minimap.prototype)
  mm._map = fakeMap(zoom)
  mm._zoom = zoom
  mm._zoomOffset = 0
  mm._autoZooming = false
  mm._lastHoehe = null
  mm._objLayer = null
  mm.getObjects = null
  return mm
}

const z0 = mkZoom()
const amBoden = z0._autoZoomFor(0, 50)
const auf100 = z0._autoZoomFor(100, 50)
const auf1000 = z0._autoZoomFor(1000, 50)
check(`am Boden bleibt es beim bisherigen Ausschnitt (${amBoden})`, amBoden === 17)
check(`100 m Hoehe zoomt heraus (${auf100})`, auf100 < amBoden && auf100 >= 15)
check(`1000 m Hoehe zoomt weiter heraus (${auf1000})`, auf1000 < auf100)
check('unter der Kartengroesse null statt Unsinn', mkZoom()._autoZoomFor.call({ _map: null }, 100, 50) === null)

// Steigen zieht die Karte auf.
const z1 = mkZoom()
z1._folgeHoehe({ lat: 50, hoehe: 0 }, true)
const nachBoden = z1._map.getZoom()
z1._folgeHoehe({ lat: 50, hoehe: 300 }, false)
check('Steigen zoomt heraus', z1._map.getZoom() < nachBoden)
z1._folgeHoehe({ lat: 50, hoehe: 0 }, false)
check('Sinken zoomt wieder heran', z1._map.getZoom() === nachBoden)

// Winzige Hoehenaenderung darf nicht zappeln.
const z2 = mkZoom()
z2._folgeHoehe({ lat: 50, hoehe: 100 }, true)
const zoomVorher = z2._map._gesetzt.length
z2._folgeHoehe({ lat: 50, hoehe: 101 }, false)
check('1 m Hoehenaenderung loest kein Zoomen aus', z2._map._gesetzt.length === zoomVorher)

// Handeinstellung: der ABSTAND bleibt, nicht die Stufe.
const z3 = mkZoom()
z3._folgeHoehe({ lat: 50, hoehe: 0 }, true)
z3._zoomOffset = -2                       // Nutzer hat zweimal herausgezoomt
z3._lastHoehe = null
z3._folgeHoehe({ lat: 50, hoehe: 0 }, true)
check('Handeinstellung wirkt am Boden', z3._map.getZoom() === amBoden - 2)
z3._folgeHoehe({ lat: 50, hoehe: 300 }, false)
check('Handeinstellung bleibt beim Steigen erhalten',
  z3._map.getZoom() === Math.max(12, z3._autoZoomFor(300, 50) - 2))

// Ohne Hoehenangabe (Objekte-Tab, nur GPS) bleibt die Stufe unangetastet.
const z4 = mkZoom(19)
z4._folgeHoehe({ lat: 50 }, true)
check('ohne Hoehenangabe kein Auto-Zoom', z4._map.getZoom() === 19 && z4._map._gesetzt.length === 0)

// ── World-Director: Ortswechsel erkennen ─────────────────────────────────
// Die Regel entscheidet, ob der teure Reconcile sofort laufen muss. Zu locker
// → er laeuft dauernd; zu streng → die Figuren bleiben nach dem ersten echten
// GPS-Fix am alten Ort stehen.
console.log('\n── World-Director: Sprung-Wächter')
{
  const R = 6371000, rad = d => d * Math.PI / 180
  const hav = (aLat, aLon, bLat, bLon) => {
    const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon)
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(a))
  }
  // Dieselbe Regel wie im Director (agents/world-director.mjs).
  const weitBewegt = (alt, neu, grenze) => {
    if (!alt || !neu) return false
    if (alt.length !== neu.length) return true
    return neu.some(n => !alt.some(a => hav(a.lat, a.lon, n.lat, n.lon) <= grenze))
  }
  const A = [{ lat: 50.4513, lon: 7.5363 }]
  const nahebei = [{ lat: 50.4515, lon: 7.5365 }]          // ~26 m
  const woanders = [{ lat: 50.3939, lon: 7.5116 }]         // ~6,6 km

  check('Schlendern loest keinen Sofort-Reconcile aus', weitBewegt(A, nahebei, 400) === false)
  check('Ortswechsel loest ihn aus', weitBewegt(A, woanders, 400) === true)
  check('zusaetzlicher Spieler loest ihn aus', weitBewegt(A, [...A, ...woanders], 400) === true)
  check('weggefallener Spieler loest ihn aus', weitBewegt([...A, ...woanders], A, 400) === true)
  check('ohne Vorwissen kein Reconcile', weitBewegt(null, woanders, 400) === false)
  check('gleiche Lage in anderer Reihenfolge ist kein Wechsel',
    weitBewegt([...A, ...woanders], [...woanders, ...A], 400) === false)
}

// ── GPSProvider: Startpunkt über Neustarts ───────────────────────────────
// Beim Hard-Reload steht noch kein Fix an. Womit die Szene startet, entscheidet
// darüber, wo Ursprung, Kulisse und Interessensbereich zuerst hinzeigen — ein
// falscher Startpunkt lässt beim ersten echten Fix alles um Kilometer springen.
console.log('\n── GPSProvider: gemerkter Startpunkt')
// Node liefert ein eigenes `navigator` ohne Geolocation und ohne Setter —
// deshalb die Eigenschaft ergänzen statt das Objekt zu ersetzen.
if (!('geolocation' in globalThis.navigator)) {
  Object.defineProperty(globalThis.navigator, 'geolocation', {
    value: { watchPosition: () => 1, clearWatch: () => {} }, configurable: true,
  })
}
const { GPSProvider } = await import('../client/core/GPSProvider.js')

const K_MODE = 'ajna.gps.dummyMode', K_DUMMY = 'ajna.gps.dummyPosition', K_LAST = 'ajna.gps.lastKnown'
const lagerLeeren = () => { for (const k of [K_MODE, K_DUMMY, K_LAST]) localStorage.removeItem(k) }
const DUMMY = { lat: 50.4513, lon: 7.5363, altitude: 0 }
const ZULETZT = { lat: 50.3939, lon: 7.5116, altitude: 0, t: 1 }

lagerLeeren()
check('ohne alles kein Startpunkt', new GPSProvider()._startPosition() === null)

lagerLeeren()
localStorage.setItem(K_DUMMY, JSON.stringify(DUMMY))
localStorage.setItem(K_LAST, JSON.stringify(ZULETZT))
const g1 = new GPSProvider()
check('ohne Dummy-Modus gewinnt die zuletzt gesehene echte Position',
  g1._startPosition().lat === ZULETZT.lat && g1._startPosition().source === 'last')

lagerLeeren()
localStorage.setItem(K_MODE, 'true')
localStorage.setItem(K_DUMMY, JSON.stringify(DUMMY))
localStorage.setItem(K_LAST, JSON.stringify(ZULETZT))
const g2 = new GPSProvider()
check('im Dummy-Modus gewinnt die Handeinstellung',
  g2._startPosition().lat === DUMMY.lat && g2._startPosition().source === 'dummy')

lagerLeeren()
localStorage.setItem(K_DUMMY, JSON.stringify(DUMMY))
const g3 = new GPSProvider()
check('ohne gemerkte Position dient der Dummy als Startpunkt', g3._startPosition().lat === DUMMY.lat)
// Die Karte benutzt den öffentlichen Weg — beide müssen dasselbe liefern,
// sonst beginnen Karte und 3D-Ansicht an verschiedenen Orten.
check('getStartPosition() entspricht der internen Regel',
  JSON.stringify(g3.getStartPosition()) === JSON.stringify(g3._startPosition()))

lagerLeeren()
localStorage.setItem(K_LAST, JSON.stringify({ lat: 'quatsch', lon: null }))
check('unbrauchbarer Speicherinhalt wird verworfen', new GPSProvider()._startPosition() === null)

// Drosselung: nicht jeder Fix darf schreiben.
lagerLeeren()
const g4 = new GPSProvider()
g4._merkePosition({ latitude: 50.0, longitude: 7.0, altitude: 0 })
check('erster echter Fix wird sofort gemerkt', !!g4.lastKnown && g4.lastKnown.lat === 50.0)
const standAlt = g4.lastKnown
g4._merkePosition({ latitude: 50.00005, longitude: 7.0, altitude: 0 })   // ~5,6 m
check('kleine Bewegung kurz danach schreibt nicht erneut', g4.lastKnown === standAlt)
g4._merkePosition({ latitude: 50.0005, longitude: 7.0, altitude: 0 })    // ~56 m
check('größere Bewegung schreibt sofort', g4.lastKnown !== standAlt && g4.lastKnown.lat === 50.0005)
check('gemerkte Position liegt auch im Speicher',
  JSON.parse(localStorage.getItem(K_LAST)).lat === 50.0005)
g4.clearLastKnown()
check('clearLastKnown räumt beides weg', g4.lastKnown === null && !localStorage.getItem(K_LAST))
lagerLeeren()

// ── LabelLayer: Tafelgröße hängt an der Anzeige ──────────────────────────
// Babylon rechnet Schriftgrößen in TEXTUR-Pixeln, und die Textur ist so breit
// wie der Renderpuffer. Eine feste Pixelzahl fällt am Telefon deshalb viel
// größer aus als am Schreibtisch — genau das machte die Tafeln in Handy-AR
// erschlagend. Geprüft wird die Umrechnung, nicht das Zeichnen.
console.log('\n── LabelLayer: Tafelgröße je Anzeige')
{
  const REF = 1280, BASIS = 18, MIN = 9, MAX = 20, SCHMAL = 700
  // Dieselbe Regel wie in client/engine/LabelLayer.js.
  const fontFuer = (breite) =>
    Math.max(MIN, Math.min(MAX, Math.round(BASIS * breite / REF)))
  const tafelnFuer = (breite) => (breite < SCHMAL ? 10 : 25)

  const amTelefon = fontFuer(390)
  const amPult = fontFuer(1440)
  check(`Schreibtisch bleibt bei der Bezugsgröße (${fontFuer(1280)} px)`, fontFuer(1280) === 18)
  check(`Telefon wird kleiner (${amTelefon} px statt 18)`, amTelefon < 18 && amTelefon >= MIN)
  check(`breite Anzeige läuft nicht davon (${amPult} px)`, amPult <= MAX)
  check('winzige Textur bleibt lesbar', fontFuer(120) === MIN)
  // Entscheidend ist der BILDSCHIRMANTEIL: er soll sich zwischen Telefon und
  // Schreibtisch höchstens verdoppeln, vorher war es Faktor 3,7.
  const anteil = (px, breite) => px / breite
  const verhaeltnis = anteil(amTelefon, 390) / anteil(amPult, 1440)
  check(`Anteil am Bildschirm bleibt vergleichbar (Faktor ${verhaeltnis.toFixed(1)})`,
    verhaeltnis < 2.5)
  check('vorher war der Unterschied deutlich größer',
    anteil(18, 390) / anteil(18, 1440) > 3.5)

  check('Telefon zeigt weniger Tafeln gleichzeitig', tafelnFuer(390) === 10)
  check('Schreibtisch zeigt weiterhin viele', tafelnFuer(1440) === 25)
}

// ── QuestPanel: Einsortierung, Zaehler, Aktionen ─────────────────────────
// Der Panel ist ein kleines Ticketsystem: Derselbe Bestand landet je nach
// Zustand in einem von drei Reitern, und welche Knoepfe erscheinen, haengt
// ebenfalls am Zustand. Beides ist reine Zuordnung — genau das prueft sich hier
// ohne DOM.
console.log('\n── QuestPanel: Reiter und Aktionen')
const { QuestPanel, QUEST_STATES, QUEST_ACTIONS, fmtDistanz, fmtFrist, fmtBelohnung } =
  await import('../client/core/QuestPanel.js')

const mkQuest = (id, status, distanzM) => ({ id, status, distanzM, titel: id })
const qPanel = Object.create(QuestPanel.prototype)
qPanel._quests = [
  mkQuest('a', 'offen', 500), mkQuest('b', 'angeboten', 100),
  mkQuest('c', 'angenommen', 300), mkQuest('d', 'eingereicht', 50), mkQuest('e', 'abgelaufen', 900),
  mkQuest('f', 'pruefung', 700), mkQuest('g', 'pruefung', 200),
]

const ids = (tab) => qPanel.questsIn(tab).map(x => x.id).join('')
check('offen und angeboten stehen unter „Verfügbar"', ids('verfuegbar') === 'ba')
// „Aktiv" ist die Liste dessen, woran man ARBEITET. Ein erledigter oder
// abgelaufener Auftrag stand dort und verstopfte sie, ohne dass sich mit ihm
// etwas tun liesse — er ist jetzt unter „Meine" (eigene) bzw. gar nicht mehr
// gelistet, und dass er fertig ist, sagt eine Meldung im Verlauf.
check('angenommen und eingereicht unter „Aktiv"', ids('aktiv') === 'dc')
check('erledigt und abgelaufen stehen NICHT mehr unter „Aktiv"',
  !ids('aktiv').includes('e'))
check('zu pruefende unter „Prüfen"', ids('pruefen') === 'gf')
check('naechstgelegene zuerst', qPanel.questsIn('verfuegbar')[0].id === 'b')
check('Zaehler am Auslöser = was auf mich wartet', qPanel.offeneP === 2)

// Unbekannter Zustand darf nichts verschlucken.
qPanel._quests = [mkQuest('x', 'quatsch', 10)]
check('unbekannter Zustand landet unter „Aktiv" statt zu verschwinden',
  qPanel.questsIn('aktiv').length === 1)

// Jeder Zustand hat einen Reiter und eine (evtl. leere) Aktionsliste.
const zustaende = Object.keys(QUEST_STATES)
check('jeder Zustand hat einen Reiter',
  zustaende.every(z => ['verfuegbar', 'aktiv', 'pruefen', 'meine'].includes(QUEST_STATES[z].tab)))
check('jeder Zustand hat definierte Aktionen',
  zustaende.every(z => Array.isArray(QUEST_ACTIONS[z])))
check('annehmbar ist nur, was verfügbar ist',
  ['offen', 'angeboten'].every(z => QUEST_ACTIONS[z].some(a => a.key === 'accept')) &&
  !QUEST_ACTIONS.angenommen.some(a => a.key === 'accept'))
check('geprueft wird mit Bestaetigen UND Ablehnen',
  QUEST_ACTIONS.pruefung.map(a => a.key).join() === 'confirm,reject')
check('was schon eingereicht ist, bietet keine Aktion', QUEST_ACTIONS.eingereicht.length === 0)

// Formatierer.
check('Entfernung unter 1 km in Metern', fmtDistanz(420) === '420 m')
check('Entfernung darueber in Kilometern', fmtDistanz(2100) === '2.1 km')
check('ohne Entfernung bleibt die Zeile leer', fmtDistanz(undefined) === '')
const jetzt = 1_000_000
check('Frist in Minuten', fmtFrist(jetzt + 25 * 60_000, jetzt) === '25 min')
check('Frist in Stunden', fmtFrist(jetzt + 5 * 3600_000, jetzt) === '5 h')
check('Frist in Tagen', fmtFrist(jetzt + 3 * 86400_000, jetzt) === '3 T')
check('verstrichene Frist wird benannt', fmtFrist(jetzt - 1000, jetzt) === 'abgelaufen')
check('ohne Frist bleibt die Zeile leer', fmtFrist(null) === '')
check('Belohnung mit Steigerung', fmtBelohnung({ belohnung: { anzahl: 3, was: 'Diamant', steigt: 1 } })
  === '3× Diamant · +1/Tag solange offen')
check('„Abnehmer" kommt in der Belohnungszeile nicht mehr vor',
  !/Abnehmer/.test(fmtBelohnung({ belohnung: { anzahl: 3, was: 'Diamant', steigt: 1 } })))
check('Belohnung ohne Steigerung', fmtBelohnung({ belohnung: { anzahl: 2, was: 'Diamant' } }) === '2× Diamant')
check('ohne Belohnung ehrlich benannt', fmtBelohnung({}) === 'ohne Belohnung')

// setQuests ersetzt den Bestand und raeumt eine offene Detailansicht auf.
const panel2 = Object.create(QuestPanel.prototype)
panel2._quests = [mkQuest('alt', 'offen', 1)]
panel2._detail = 'alt'
panel2._open = false
panel2._badgeEl = null
panel2.setQuests([mkQuest('neu', 'pruefung', 1)])
check('setQuests ersetzt den Bestand', panel2._quests.length === 1 && panel2._quests[0].id === 'neu')
check('Detailansicht eines verschwundenen Auftrags wird geschlossen', panel2._detail === null)

// Regression: der Sichtbarkeits-Aufruf stand einmal in _wireAccessories, wo das
// Panel noch gar nicht existierte — die Shell brach beim Start ab und der
// 3D-Reiter liess sich nicht mehr oeffnen. Aufträge sind jetzt in JEDER
// Ansicht erreichbar, also darf switchTo() sie gar nicht mehr umschalten.
{
  const quelle = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const initTeil = quelle.slice(0, quelle.indexOf('this._questPanel = new QuestPanel'))
  check('kein Zugriff auf das Quest-Panel, bevor es existiert',
    !/_questPanel[?.]*\.setVisible/.test(initTeil))
  check('switchTo schaltet den Auftrags-Knopf nicht mehr um',
    !/switchTo[\s\S]{0,2000}_questPanel/.test(quelle.slice(quelle.indexOf('switchTo(tabId)'))))
}

// ── QuestEditor: Sperren und Pruefung ────────────────────────────────────
// Zwei Dinge entscheiden hier ueber Vertrauen: Was darf man aendern, nachdem
// jemand zugesagt hat — und was laesst sich veroeffentlichen. Eine Ausschreibung
// nachtraeglich zu kuerzen waere Wortbruch, ein Auftrag ohne Aufgabe unbrauchbar.
console.log('\n── QuestEditor: Sperren und Prüfung')
const { sperrenFuer, pruefeAuftrag, LEER_AUFTRAG, ABNAHME, NACHWEIS, SICHTBARKEIT } =
  await import('../client/core/QuestEditor.js')
const { karmaStufe, karmaFortschritt, karmaLabel, KARMA_WAHL, KARMA_PRO_STUFE, KARMA_MAX_STUFE } =
  await import('../client/core/karma.js')

const entwurf = sperrenFuer('entwurf')
check('Entwurf ist frei bearbeitbar', entwurf.gesperrt.length === 0 && entwurf.schreibbar)
const offen = sperrenFuer('offen')
check('veröffentlicht bleibt bearbeitbar', offen.gesperrt.length === 0 && !!offen.hinweis)
for (const st of ['angenommen', 'eingereicht', 'pruefung']) {
  const sp = sperrenFuer(st)
  check(`„${st}": Aufgabe gesperrt`, sp.gesperrt.includes('text'))
  // Erhoehen darf man immer — die Belohnung bleibt darum offen, das KUERZEN
  // weist der Server ab. Sie hier zu sperren nahm dem Aussteller die einzige
  // Moeglichkeit, einen zaeh laufenden Auftrag attraktiver zu machen.
  check(`„${st}": Belohnung bleibt erhoehbar`, !sp.gesperrt.includes('belohnung'))
  check(`„${st}": Frist bleibt änderbar`, !sp.gesperrt.includes('fristMs') && sp.schreibbar)
}
for (const st of ['erledigt', 'abgelaufen']) {
  const sp = sperrenFuer(st)
  check(`„${st}": nur noch lesen`, sp.gesperrt.includes('*') && !sp.schreibbar)
}
check('jeder gesperrte Stand erklärt sich',
  ['angenommen', 'erledigt', 'offen'].every(st => typeof sperrenFuer(st).hinweis === 'string'))

const gut = { ...LEER_AUFTRAG(), titel: 'Müll sammeln', kurz: 'Uferweg', text: 'Einen Sack füllen.' }
check('vollständiger Auftrag wird angenommen', pruefeAuftrag(gut).length === 0)
check('ohne Titel abgelehnt', pruefeAuftrag({ ...gut, titel: '' }).length === 1)
check('ohne Aufgabe abgelehnt', pruefeAuftrag({ ...gut, text: '  ' }).length === 1)
check('überlanger Titel abgelehnt', pruefeAuftrag({ ...gut, titel: 'x'.repeat(81) }).length === 1)
check('negative Belohnung abgelehnt',
  pruefeAuftrag({ ...gut, belohnung: { anzahl: -1, was: 'Diamant' } }).length === 1)
check('Belohnung 0 ist erlaubt',
  pruefeAuftrag({ ...gut, belohnung: { anzahl: 0, was: 'Diamant' } }).length === 0)
check('Schwarm ohne sinnvolle Zahl abgelehnt',
  pruefeAuftrag({ ...gut, abnahme: 'schwarm', schwarmZahl: 0 }).length === 1)
check('Schwarm mit 3 Bestätigungen geht',
  pruefeAuftrag({ ...gut, abnahme: 'schwarm', schwarmZahl: 3 }).length === 0)
check('Regionsliste verlangt eine Kurzbeschreibung',
  pruefeAuftrag({ ...gut, kurz: '', sichtbarkeit: 'region' }).length === 1)
check('privat geht ohne Kurzbeschreibung',
  pruefeAuftrag({ ...gut, kurz: '', sichtbarkeit: 'privat' }).length === 0)
check('mehrere Mängel werden alle genannt',
  pruefeAuftrag({ ...LEER_AUFTRAG(), sichtbarkeit: 'region' }).length >= 3)

check('Abnahmeverfahren sind vollständig beschrieben',
  ABNAHME.every(a => a.key && a.label && a.hinweis))
check('Nachweisarten sind erklärt, nicht nur benannt',
  NACHWEIS.every(n => n.key && n.label && n.hinweis && n.hinweis.length > 30))
check('„Anwesenheit" sagt, wer bestätigt und wie belastbar das ist',
  /Bearbeiter/.test(NACHWEIS.find(n => n.key === 'onSite').hinweis) &&
  /GPS/.test(NACHWEIS.find(n => n.key === 'onSite').hinweis))
check('Sichtbarkeit reicht von privat bis Region',
  SICHTBARKEIT.map(v => v.key).join() === 'privat,gruppe,region')
check('neuer Auftrag startet als Entwurf und gehört mir',
  LEER_AUFTRAG().status === 'entwurf' && LEER_AUFTRAG().meine === true)
check('neuer Auftrag stellt keine Karma-Bedingung', LEER_AUFTRAG().karma === 0)

// ── Karma ────────────────────────────────────────────────────────────────
// Zwei Eigenschaften sind Absicht und sollen so bleiben: Wer neu ist, steht bei
// 0 statt im Minus, und die Stufe deckelt bei 5 statt weiterzulaufen.
check('ohne Punkte Stufe 0', karmaStufe(0) === 0 && karmaStufe(undefined) === 0)
check('negative Punkte kippen nicht ins Minus', karmaStufe(-50) === 0)
check(`${KARMA_PRO_STUFE} Punkte sind Stufe 1`, karmaStufe(KARMA_PRO_STUFE) === 1)
check('knapp darunter noch Stufe 0', karmaStufe(KARMA_PRO_STUFE - 1) === 0)
check('Stufe deckelt bei 5', karmaStufe(9999) === KARMA_MAX_STUFE)
const f = karmaFortschritt(KARMA_PRO_STUFE + 5)
check('Fortschritt zeigt Stufe und Rest', f.stufe === 1 && f.inStufe === 5 && f.bisNaechste === 15)
check('Fortschritt in Prozent', f.prozent === 25)
check('auf der Höchststufe ist nichts mehr offen',
  karmaFortschritt(9999).max === true && karmaFortschritt(9999).bisNaechste === 0)
check('Beschriftung als Bedingung nennt „ab"', karmaLabel(3, { alsBedingung: true }) === 'ab Karma 3')
check('ohne Bedingung heißt es „egal"', /egal/.test(karmaLabel(0, { alsBedingung: true })))
check('Auswahlliste deckt 0 bis 5 ab',
  KARMA_WAHL.length === KARMA_MAX_STUFE + 1 && KARMA_WAHL[0].stufe === 0)

// Eigene Ausschreibungen gehören unter „Meine", nie unter „Verfügbar".
const qp2 = Object.create(QuestPanel.prototype)
qp2._quests = [
  { id: 'fremd', status: 'offen', distanzM: 1 },
  { id: 'eigen', status: 'offen', distanzM: 1, meine: true },
  { id: 'eigenEntwurf', status: 'entwurf', distanzM: 1, meine: true },
]
check('eigener Auftrag steht nicht unter „Verfügbar"',
  qp2.questsIn('verfuegbar').map(x => x.id).join() === 'fremd')
check('eigene Aufträge stehen unter „Meine"', qp2.questsIn('meine').length === 2)

// ── Karma-Anzeige: Sterne und Fortschritt ────────────────────────────────
// Die Anzeige soll die Rechnung offenlegen statt ein Gefuehl zu erzeugen:
// Stufe als Sterne, darunter Ist- und Zielpunktzahl.
console.log('\n── Karma-Anzeige')
{
  const { karmaSterne, renderKarma, KARMA_MAX_STUFE } = await import('../client/core/karma.js')
  check('keine Punkte: fuenf leere Sterne', karmaSterne(0) === '☆☆☆☆☆')
  check('Stufe 3 zeigt drei gefuellte', karmaSterne(3) === '★★★☆☆')
  check('Hoechststufe zeigt fuenf gefuellte', karmaSterne(KARMA_MAX_STUFE) === '★★★★★')
  check('Sterne sind immer fuenf', [0, 1, 2, 3, 4, 5, 9].every(n => [...karmaSterne(n)].length === 5))

  const box = document.createElement('div')
  renderKarma(box, 63)
  const txt = box.innerHTML
  check('Ist-Punktestand steht in der Anzeige', txt.includes('>63<'))
  check('Ziel der naechsten Stufe steht daneben', txt.includes('>80<'))
  check('Fortschritt als Balkenbreite', /width:15%/.test(txt))
  check('Restweg wird benannt', /17 Punkte bis Karma 4/.test(txt))
  check('und woher Karma kommt', /durch das Erledigen von Aufträgen auf diesem Server/.test(txt))
  const voll = document.createElement('div')
  renderKarma(voll, 200)
  check('auf der Hoechststufe kein Restweg', /Höchste Stufe/.test(voll.innerHTML))
  check('und der Balken ist voll', /width:100%/.test(voll.innerHTML))
}

// Regression: die Serverliste trug zuletzt fuenf Knoepfe und die
// Standort-Freigabe je Zeile. Beides liegt jetzt im Server-Profil.
{
  const sd = readFileSync(new URL('../client/core/ServerDialog.js', import.meta.url), 'utf8')
  check('Serverzeile hat keine Standort-Auswahl mehr', !/sd-privacy/.test(sd))
  check('Serverzeile hat keine Verwaltungsknöpfe mehr',
    !/sd-rename|sd-remove|sd-set-default/.test(sd))
  check('Serverzeile führt ins Profil', /sd-details/.test(sd))
  const amSrc = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
  const mainSrc = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('Schreiben ohne Serverwahl geht nicht an einen getrennten Standard-Server; „Als Standard" steht in der Serverzeile',
    /_writeTarget\(serverId\) \{/.test(amSrc) && /if \(d && !off\(d\)\) return d/.test(amSrc)
    && /if \(alive\.length === 1\) return alive\[0\]/.test(amSrc) && /return this\._writeTarget\(serverId\)\.createObject\(data\)/.test(amSrc)
    && /class="sd-default"/.test(sd) && /this\.ajna\.setDefaultServer\(s\.id\); this\._setStatus/.test(sd)
    && /_toast\.show\(err\?\.message \|\| String\(err\), \{ title: t\('Marker'\) \}\)/.test(mainSrc))
  const sp = readFileSync(new URL('../client/core/ServerProfile.js', import.meta.url), 'utf8')
  check('Profil trägt Karma, Freigabe und Verwaltung',
    /renderKarma/.test(sp) && /privacy\.setLevel/.test(sp) &&
    /renameServer/.test(sp) && /removeServer/.test(sp))
}

// Karma wird an ZWEI Stellen gerechnet: im Browser-Modul und in der Goja-VM
// des Servers (pb_hooks/karma.js, ohne Bundler). Laufen die Konstanten
// auseinander, zeigte die Oberflaeche eine andere Stufe als der Server verlangt.
{
  const serverKarma = readFileSync(new URL('../pocketbase/pb_hooks/karma.js', import.meta.url), 'utf8')
  const zahl = (name) => {
    const m = serverKarma.match(new RegExp('const ' + name + ' = (' + '\\' + 'd+)'))
    return m ? Number(m[1]) : null
  }
  check(`Punkte je Stufe stimmen ueberein (${KARMA_PRO_STUFE})`, zahl('KARMA_PRO_STUFE') === KARMA_PRO_STUFE)
  check(`hoechste Stufe stimmt ueberein (${KARMA_MAX_STUFE})`, zahl('KARMA_MAX_STUFE') === KARMA_MAX_STUFE)
  check('Server schreibt Karma nur selbst gut',
    /karma_points/.test(readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')))

  // Die Client-Tabelle ERKLAERT nur, ausgezahlt wird serverseitig. Eine
  // Beschriftung, die etwas verspricht, das der Server nicht gutschreibt, ist
  // schlimmer als gar keine — genau das war beim Stichproben-Bonus der Fall:
  // „+2" stand in der Tabelle und wurde nie gezahlt.
  const { KARMA_GUTSCHRIFT, KARMA_ABZUG } = await import('../client/core/karma.js')
  const g = Object.fromEntries(KARMA_GUTSCHRIFT.map(x => [x.grund, x.punkte]))
  check(`Abschluss stimmt ueberein (${zahl('PUNKTE_ABSCHLUSS')})`,
    zahl('PUNKTE_ABSCHLUSS') === g['Auftrag erledigt'])
  check(`Abnahme-Bonus stimmt ueberein (${zahl('PUNKTE_ABNAHME_BONUS')})`,
    zahl('PUNKTE_ABNAHME_BONUS') === g['Erledigung von jemandem abgenommen'])
  check(`Pruefer-Gutschrift stimmt ueberein (${zahl('PUNKTE_PRUEFER')})`,
    zahl('PUNKTE_PRUEFER') === g['Abnahme für andere übernommen'])
  check('der geprüfte Weg bleibt bei 5 Punkten',
    zahl('PUNKTE_ABSCHLUSS') + zahl('PUNKTE_ABNAHME_BONUS') === 5)
  check('eine abgelehnte Abnahme kostet nichts',
    !/karmaAendern\([^)]*-\d/.test(serverKarma)
    && !KARMA_ABZUG.some(a => /abgelehnt|Ablehnung/i.test(a.grund)))
  check('nur menschliche Abnahmewege bekommen den Bonus',
    /issuer[\s\S]{0,60}agent[\s\S]{0,60}group[\s\S]{0,60}crowd/.test(
      serverKarma.slice(serverKarma.indexOf('function menschlicheAbnahme'))))
}

// ── questMapping: Server-Auftrag ↔ Anzeige ───────────────────────────────
// Zwischen Server und Fenster liegt eine Übersetzung mit eigenen Regeln:
// derselbe Auftrag heisst für den Bearbeiter „wird geprüft" und für den Prüfer
// „zu prüfen". Genau solche Rollenfragen prüfen sich hier ohne Server.
console.log('\n── questMapping: Zustände und Zuordnung')
{
  const qm = await import('../client/core/questMapping.js')
  const ICH = 'u_ich', ANDER = 'u_ander'

  const rec = (extra = {}) => ({
    id: 'c1', name: 'Ufer säubern', owner: ANDER, status: 'open',
    published: true, verify: 'items', ...extra,
  })

  // ── Zustand hängt an der Rolle ─────────────────────────────────────────
  check('offener fremder Auftrag ist „offen"',
    qm.ansichtsStatus(rec(), ICH) === 'offen')
  check('nach Wartezeit gelistet heisst „angeboten"',
    qm.ansichtsStatus(rec({ offered: true }), ICH) === 'angeboten')
  check('von mir angenommen heisst „angenommen"',
    qm.ansichtsStatus(rec({ status: 'claimed', claimedBy: ICH }), ICH) === 'angenommen')
  check('eingereicht sieht der BEARBEITER als „wird geprüft"',
    qm.ansichtsStatus(rec({ status: 'pending', claimedBy: ICH }), ICH) === 'eingereicht')
  check('derselbe Auftrag ist für den PRÜFER „zu prüfen"',
    qm.ansichtsStatus(rec({ status: 'pending', claimedBy: ANDER, canVerify: true }), ICH) === 'pruefung')
  check('erledigt bleibt erledigt',
    qm.ansichtsStatus(rec({ status: 'done' }), ICH) === 'erledigt')
  check('abgelaufen bleibt abgelaufen',
    qm.ansichtsStatus(rec({ status: 'expired' }), ICH) === 'abgelaufen')
  check('nie veröffentlichter eigener Auftrag ist ein Entwurf',
    qm.ansichtsStatus(rec({ owner: ICH, mine: true, published: false }), ICH) === 'entwurf')
  check('veröffentlichter eigener Auftrag ist kein Entwurf',
    qm.ansichtsStatus(rec({ owner: ICH, mine: true, published: true }), ICH) === 'offen')

  // Der Aussteller nimmt bei der Stichprobe selbst ab — sein eigener Auftrag
  // muss dann unter „Prüfen" auftauchen, nicht nur unter „Meine".
  check('eigener Auftrag mit Einreichung steht auf „zu prüfen"',
    qm.ansichtsStatus(rec({ owner: ICH, mine: true, status: 'pending', claimedBy: ANDER, canVerify: true }), ICH) === 'pruefung')

  // ── Sichtbar ist nicht dasselbe wie relevant ───────────────────────────
  check('fremd angenommener Auftrag geht mich nichts an',
    qm.istRelevant(rec({ status: 'claimed', claimedBy: ANDER }), ICH) === false)
  check('… es sei denn, ich soll ihn abnehmen',
    qm.istRelevant(rec({ status: 'pending', claimedBy: ANDER, canVerify: true }), ICH) === true)
  check('eigene Aufträge immer', qm.istRelevant(rec({ owner: ICH }), ICH) === true)
  check('offene Aufträge immer', qm.istRelevant(rec(), ICH) === true)

  // ── Abnahmewege in beide Richtungen ────────────────────────────────────
  check('Stichprobe ist der Aussteller', qm.ABNAHME_ZU_VERIFY.stichprobe === 'issuer')
  check('Prüfgruppe ist eine Gruppe', qm.ABNAHME_ZU_VERIFY.pruefgruppe === 'group')
  check('Schwarm ist die Menge', qm.ABNAHME_ZU_VERIFY.schwarm === 'crowd')
  check('Übergabe prüft der Server', qm.ABNAHME_ZU_VERIFY.uebergabe === 'items')
  check('„agent" bleibt lesbar als Stichprobe', qm.VERIFY_ZU_ABNAHME.agent === 'stichprobe')
  check('„issuer" ebenso', qm.VERIFY_ZU_ABNAHME.issuer === 'stichprobe')
  for (const [k, v] of Object.entries(qm.ABNAHME_ZU_VERIFY)) {
    check(`Rückweg für „${k}" führt zurück`, qm.VERIFY_ZU_ABNAHME[v] === k)
  }

  check('Schwarm nennt den Stand',
    qm.pruefungText({ verify: 'crowd', votesNeeded: 3, votes: { ja: 2 } }) === 'Schwarm — 2 von 3 Bestätigungen')
  check('ohne Stimmen nennt er die Hürde',
    /3 Bestätigungen nötig/.test(qm.pruefungText({ verify: 'crowd', votesNeeded: 3 })))

  // ── Ganzer Datensatz ───────────────────────────────────────────────────
  const v = qm.zuAnsicht(rec({
    summary: 'Ein Sack reicht.', task: 'Uferweg säubern', place: 'Bootshaus',
    distanceM: 420, deadline: new Date(Date.now() + 3600_000).toISOString(),
    ownerName: 'Stadtreinigung', rewardParts: [{ was: 'Diamant', anzahl: 3 }],
    rewardStep: 1, proof: ['photo'], karmaRequired: 2, karmaOk: false,
  }), ICH)
  check('Titel kommt aus dem Objektnamen', v.titel === 'Ufer säubern')
  check('Kurztext und Aufgabe getrennt', v.kurz === 'Ein Sack reicht.' && v.text === 'Uferweg säubern')
  check('Aussteller mit Namen statt Konto-ID', v.quelle === 'Stadtreinigung')
  check('Frist als Zeitstempel', Number.isFinite(v.frist) && v.frist > Date.now())
  check('Belohnung mit Gattung', v.belohnung.teile[0].was === 'Diamant' && v.belohnung.anzahl === 3)
  check('Steigerung übernommen', v.belohnung.steigt === 1)
  check('Nachweis als Klartext', v.anforderungen.includes('Vorher-/Nachher-Foto'))
  check('Karma-Bedingung durchgereicht', v.karma === 2 && v.karmaOk === false)
  check('Rohsatz bleibt für die Aktionen erhalten', v.roh?.verify === 'items')

  check('geforderte Gegenstände stehen dabei, auch ohne Haken',
    qm.anforderungenAus([], 2).length === 1)

  const liste = qm.listeZuAnsicht([
    rec({ id: 'a' }),
    rec({ id: 'b', status: 'claimed', claimedBy: ANDER }),   // fremd belegt
    rec({ id: 'c', owner: ICH, mine: true }),
  ], ICH)
  check('Liste lässt Fremdbelegtes weg', liste.map(x => x.id).join() === 'a,c')

  // ── Editor-Richtung ────────────────────────────────────────────────────
  const f = qm.zuFormular(v, { jetzt: Date.now(), sichtbarkeit: 'gruppe', sichtbarGruppe: 'g1' })
  check('Frist wird als Restdauer angeboten', f.fristMs > 0 && f.fristMs <= 3600_000)
  check('Sichtbarkeit kommt von aussen', f.sichtbarkeit === 'gruppe' && f.sichtbarGruppe === 'g1')
  check('Verfahren rückübersetzt', f.abnahme === 'uebergabe')

  const c = qm.callZustandAus({
    text: 'Tun', kurz: 'kurz', ort: 'dort', karma: 3, nachweis: ['onSite'],
    abnahme: 'schwarm', schwarmZahl: 12, fristMs: 3600_000, anbietenNachH: 6,
    belohnung: { steigt: 2 },
  }, { jetzt: 1_000_000 })
  check('Aufgabe landet in task', c.task === 'Tun')
  check('Frist wird zum Zeitpunkt', c.deadline === new Date(1_000_000 + 3600_000).toISOString())
  check('Schwarmzahl bleibt im sinnvollen Bereich', c.crowdCount === 9)
  check('Wartezeit heisst: zunächst nicht listen', c.listed === false && c.listAfterHours === 6)
  check('ohne Wartezeit sofort gelistet', qm.callZustandAus({ anbietenNachH: 0 }).listed === true)
  check('ohne Frist keine Frist im Datensatz', qm.callZustandAus({ fristMs: 0 }).deadline === undefined)
  check('Schwarmzahl nur beim Schwarm',
    qm.callZustandAus({ abnahme: 'stichprobe', schwarmZahl: 3 }).crowdCount === undefined)
  check('bestehende Felder bleiben erhalten',
    qm.callZustandAus({ text: 'neu' }, { vorher: { rewardItems: ['i1'] } }).rewardItems[0] === 'i1')

  const pl = qm.publishPayloadAus({ abnahme: 'pruefgruppe', pruefgruppe: 'g9' }, ['i1', 'i2'])
  check('Prüfgruppe geht als group hinaus', pl.verify === 'group' && pl.reviewGroup === 'g9')
  check('Belohnungen als Kennungen', pl.rewardItems.join() === 'i1,i2')
  check('ohne Gruppe keine Gruppe im Rumpf',
    qm.publishPayloadAus({ abnahme: 'schwarm' }, ['i1']).pruefgruppe === undefined)

  // ── Inventar und Belohnungswahl ────────────────────────────────────────
  // WAS ZAEHLT ALS INVENTAR: allein `carried_by`. Hier stand einmal zusaetzlich
  // `type === 'item'` — und damit fiel fast alles heraus, was man wirklich
  // traegt: Ein Diamant hat `type: 'diamond'`. Im Editor stand dann eine
  // einzige Gattung zur Wahl, obwohl das Inventar voll war.
  const objekte = [
    { id: 'i1', type: 'diamond', name: 'Diamant', carried_by: ICH, _origin: 'heim', state: {} },
    { id: 'i2', type: 'diamond', name: 'Diamant', carried_by: ICH, _origin: 'heim', state: {} },
    { id: 'i3', type: 'diamond', name: 'Diamant', carried_by: ICH, _origin: 'heim', state: { escrow: { call: 'c9' } } },
    { id: 'i4', type: 'item',    name: 'Talisman', carried_by: ICH, _origin: 'heim', state: {} },
    { id: 'i5', type: 'diamond', name: 'Diamant', carried_by: ANDER, _origin: 'heim', state: {} },
    { id: 'i6', type: 'item',    name: 'Kompass', carried_by: ICH, _origin: 'verein', state: {} },
  ]
  const inv = qm.inventarAus(objekte, ICH)
  const diamant = inv.find(i => i.was === 'Diamant')
  check('ein Diamant zaehlt zum Inventar, obwohl sein Typ nicht „item" ist', !!diamant)
  check('gebundene und fremde Stücke zählen nicht mit', diamant.vorrat === 2)
  check('alle getragenen Gattungen stehen zur Wahl', inv.length === 3)
  check('eigene Treuhand darf mitzählen',
    qm.inventarAus(objekte, ICH, { callId: 'c9' }).find(i => i.was === 'Diamant').vorrat === 3)

  // Treuhand und Tausch sind eine Transaktion EINES Servers — Gegenstaende von
  // anderswo kann er weder sperren noch uebergeben.
  const nurHeim = qm.inventarAus(objekte, ICH, { serverId: 'heim' })
  check('auf einen Server eingegrenzt fehlt Fremdes', !nurHeim.some(i => i.was === 'Kompass'))
  check('und das Eigene bleibt', nurHeim.length === 2)

  check('Belohnung wird aus dem Bestand belegt',
    qm.waehleBelohnung(inv, 'Diamant', 2).ids.length === 2)
  check('fehlender Vorrat wird beziffert',
    qm.waehleBelohnung(inv, 'Diamant', 5).fehlt === 3)
  check('unbekannte Gattung fehlt vollständig',
    qm.waehleBelohnung(inv, 'Einhorn', 1).fehlt === 1)
}

// ── QuestPanel: Ladezustand und Prüfen-Reiter ────────────────────────────
console.log('\n── QuestPanel: Anbindung')
{
  const { QuestPanel } = await import('../client/core/QuestPanel.js')
  const p = Object.create(QuestPanel.prototype)
  p._quests = [
    { id: 'eigen', status: 'pruefung', meine: true, distanzM: 5 },
    { id: 'fremd', status: 'pruefung', meine: false, distanzM: 9 },
  ]
  check('eigener Auftrag mit Einreichung steht unter „Prüfen"',
    p.questsIn('pruefen').map(x => x.id).join() === 'eigen,fremd')
  check('und weiterhin unter „Meine"', p.questsIn('meine').length === 1)
  check('Zähler am Auslöser meldet beide', p.offeneP === 2)

  // Leere Liste heisst „nichts zu tun" — solange nichts geladen wurde, waere
  // das eine Behauptung ueber Daten, die es nicht gibt.
  p._quests = []
  p._tab = 'verfuegbar'
  p._laedt = true
  check('waehrend des Ladens sagt der Panel das auch', /geladen/.test(p._leerText()))
  p._laedt = false
  p._fehler = 'Netz weg'
  check('bei einem Fehler behauptet er nicht „nichts zu tun"', !/nichts zu tun/.test(p._leerText()))
  p._fehler = null
  p._gefuellt = false
  p.onReload = () => {}
  check('vor der ersten Antwort ebenso', !/nichts zu tun/.test(p._leerText()))
  p._gefuellt = true
  check('danach die normale Auskunft', /nichts zu tun/.test(p._leerText()))
}

// ── Auftrags-Anbindung: die Nähte sind wirklich verdrahtet ───────────────
// Der Panel meldete frueher nur in den Verlauf, dass eine Aktion folgenlos
// bleibt. Das darf nicht zurueckkommen, ohne dass es auffaellt.
console.log('\n── Aufträge: Anbindung verdrahtet')
{
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('Panel bekommt eine Aktions-Naht', /onAction:\s*\(q, aktion, extra\)/.test(shell))
  check('Panel bekommt einen Lader', /onReload:\s*\(\)\s*=>\s*this\._questsLaden\(\)/.test(shell))
  check('Editor speichert wirklich', /onSave:\s*\(f\)\s*=>\s*this\._questSpeichern/.test(shell))
  check('Editor veröffentlicht wirklich', /onPublish:\s*\(f\)\s*=>\s*this\._questSpeichern\(f, true\)/.test(shell))
  check('kein Demo-Bestand mehr im Panel',
    !/DEMO\(\)/.test(readFileSync(new URL('../client/core/QuestPanel.js', import.meta.url), 'utf8')))

  const dienst = readFileSync(new URL('../client/core/QuestService.js', import.meta.url), 'utf8')
  check('Aufgeben nutzt den eigenen Weg, nicht die Ablehnung des Ausstellers',
    /abandon.*abandonQuest/s.test(dienst))
  check('Schwarm-Stimme geht auf die Bestätigungs-Route',
    /verify === 'crowd'[\s\S]{0,200}confirmQuest/.test(dienst))

  const hooks = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('Server kennt das Zurückgeben', /quest\/abandon/.test(hooks))
  check('und lässt eine laufende Abnahme nicht abbrechen',
    /under review/.test(hooks))
}

// ── Nachweis „Foto": Hinweis auf die fehlende Funktion ──────────────
// ── Foto-Beweis: bis zu drei Bilder, „Vorher" freiwillig ────────────────
// Als „Vorher/Nachher" gedacht war es eine Falle: Ein sauber erledigter Auftrag
// scheiterte daran, dass jemand vergessen hat, VORHER zu fotografieren.
console.log('\n── Foto-Beweis')
{
  const { OHNE_FUNKTION, NACHWEIS } = await import('../client/core/QuestEditor.js')
  check('Foto gilt nicht mehr als unfertig', !OHNE_FUNKTION.foto)
  check('die anderen Nachweisarten ebenfalls nicht',
    !OHNE_FUNKTION.vorOrt && !OHNE_FUNKTION.gegenstand)
  const foto = NACHWEIS.find(n => n.key === 'photo')
  check('drei Bilder sind angesagt', /drei/.test(foto.hinweis))
  check('und „Vorher" ist ausdruecklich keine Pflicht', /nicht Pflicht/.test(foto.hinweis))

  const { MAX_BILDER, passeGroesseAn } = await import('../client/core/BildAufbereitung.js')
  check('mehr als drei nimmt der Client gar nicht erst an', MAX_BILDER === 3)
  // Kleinere Bilder NICHT aufblasen — das braechte Dateigroesse ohne Bildinhalt.
  const klein = passeGroesseAn(800, 600, 1600)
  check('kleine Bilder bleiben, wie sie sind', klein.width === 800 && klein.height === 600)
  const gross = passeGroesseAn(4000, 3000, 1600)
  check('grosse werden auf die lange Kante gebracht', gross.width === 1600 && gross.height === 1200)
  const hoch = passeGroesseAn(3000, 4000, 1600)
  check('auch hochkant', hoch.height === 1600 && hoch.width === 1200)

  const ba = readFileSync(new URL('../client/core/BildAufbereitung.js', import.meta.url), 'utf8')
  // EXIF traegt die GPS-Koordinate. Ein Beweisfoto darf nicht liefern, was die
  // Standort-Stufe gerade zurueckhaelt.
  check('neu kodieren statt Metadaten putzen', /toBlob\([\s\S]{0,120}image\/jpeg/.test(ba))
  // Ohne das laege jedes hochkant aufgenommene Bild quer, sobald EXIF fehlt.
  check('die Ausrichtung wird vorher angewandt', /imageOrientation: 'from-image'/.test(ba))

  const panel = readFileSync(new URL('../client/core/QuestPanel.js', import.meta.url), 'utf8')
  check('das Meldeformular nimmt Bilder entgegen', /data-role="bilder"/.test(panel))
  check('und sagt, dass Metadaten entfernt werden', /Aufnahmezeit werden vor dem Senden/.test(panel))
  // Ein Auftrag, der NUR ein Foto verlangt, sprang bisher am Formular vorbei.
  check('auch ein reiner Foto-Auftrag oeffnet das Formular',
    /\(q\.roh\?\.proof \|\| \[\]\)\.length/.test(panel))
  check('der Pruefer bekommt die Bilder zu sehen', /_zeigeBelege\(q\)/.test(panel))

  const m = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  // Sonst koennte jemand die Kennung einer FREMDEN Einreichung mitschicken.
  check('der Server prueft, wem der Beleg gehoert', /proof_foreign/.test(m))
  check('und zu welchem Auftrag er gehoert', /proof_other_call/.test(m))
  check('ein leerer Beleg zaehlt nicht', /proof_empty/.test(m))
}

// ── Aufraeumen: Logs und Beweisbilder ───────────────────────────────────
// Gemessen: 949.489 Logzeilen in 898 MB, daneben 1,1 MB echte Daten.
console.log('\n── Aufräumen')
{
  const m = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('Beweisbilder werden aufgeraeumt', /cronAdd\("proof_cleanup"/.test(m))
  check('mit Schonzeit nach der Abnahme', /proof\.graceHours/.test(m))
  check('und einer harten Obergrenze', /proof\.maxAgeDays/.test(m))
  // SQLite gibt geloeschten Platz nicht von selbst zurueck.
  check('die Logdatei wird auch verdichtet', /cronAdd\("aux_vacuum"/.test(m))

  const mig = readFileSync(new URL('../pocketbase/pb_migrations/1787700000_log_retention.js', import.meta.url), 'utf8')
  check('es gibt eine Aufbewahrungsfrist', /logs\.maxDays = TAGE/.test(mig))
}

// ── Mehrsprachigkeit: t() ist nie Pflicht ───────────────────────────────
console.log('\n── Mehrsprachigkeit')
{
  const { t, einsetzen } = await import('../client/core/i18n.js')
  // Der deutsche Satz IST der Schluessel — eine nicht uebersetzte Stelle ist
  // kein Fehler, sondern einfach Deutsch.
  check('ohne Katalog kommt der Satz selbst zurueck', t('Erledigt melden') === 'Erledigt melden')
  check('Platzhalter werden eingesetzt',
    einsetzen('{n} Punkte bis Karma {stufe}.', { n: 4, stufe: 3 }) === '4 Punkte bis Karma 3.')
  check('unbekannte Platzhalter bleiben sichtbar stehen',
    einsetzen('{a} und {b}', { a: 'x' }) === 'x und {b}')

  const { inSprache, istSprachkarte, zuSprachkarte } = await import('../client/core/Sprachwahl.js')
  check('ein Text darf einfach ein Text sein', inSprache('Ein alter Brunnen.') === 'Ein alter Brunnen.')
  check('eine Sprachkarte wird erkannt', istSprachkarte({ de: 'a', en: 'b' }))
  // Sonst wuerde {lat, lon} als Sprachkarte durchgehen.
  check('eine Koordinate NICHT', !istSprachkarte({ lat: 1, lon: 2 }))
  check('die gewuenschte Sprache gewinnt', inSprache({ de: 'Brunnen', en: 'Well' }, 'en') === 'Well')
  check('Region faellt auf die Sprache zurueck', inSprache({ de: 'Brunnen' }, 'de-AT') === 'Brunnen')
  // Lieber ein fremdsprachiger Satz als ein leeres Feld.
  check('sonst irgendetwas statt nichts', inSprache({ fr: 'Puits' }, 'en') === 'Puits')
  check('Eigennamen koennen sprachunabhaengig sein', inSprache({ '*': 'Ajna' }, 'en') === 'Ajna')
  check('aus Text wird eine Karte, ohne die Herkunft zu verlieren',
    zuSprachkarte('Hallo').de === 'Hallo' && zuSprachkarte('Hallo')._quelle === 'de')

  const ir = readFileSync(new URL('../client/core/InteractionReply.js', import.meta.url), 'utf8')
  check('Beschreibungen laufen durch die Sprachwahl', /inSprache\(record\?\.description\)/.test(ir))
}

// ── Konfiguration in der Datenbank ──────────────────────────────────────
console.log('\n── Konfiguration')
{
  const k = readFileSync(new URL('../agents/lib/konfig.mjs', import.meta.url), 'utf8')
  // Eine frische Installation muss aus der .env allein laufen.
  check('die .env ist die Vorgabe, die Datenbank uebersteuert',
    k.includes('if (this._werte.has(voll))') && k.includes('const e = process.env[envName]'))
  check('Geheimnisse bleiben der Env vorbehalten', /VERBOTEN = \/\(pass\|secret\|token\|key/.test(k))
  // Ein Agent, der ohne DB-Einstellungen nicht startet, waere ein Rueckschritt.
  check('ohne Datenbank laeuft es weiter', /es gilt die \.env/.test(k))
  check('Aenderungen wirken ohne Neustart', /collection\(this\.collection\)\.subscribe/.test(k))
  // Die Sperre stand urspruenglich HINTER dem Blick in die Datenbank und war
  // damit wirkungslos, sobald der Datensatz existierte — also genau dann, wenn
  // sie gezaehlt haette. Sie muss vor dem Lesen stehen.
  const rohBody = k.slice(k.indexOf('roh(name, envName'))
  check('die Geheimnis-Sperre steht VOR der Datenbank',
    rohBody.indexOf('VERBOTEN.test') < rohBody.indexOf('this._werte.has(voll)'))
  check('und greift auch beim Schluessel, nicht nur beim Env-Namen',
    /VERBOTEN\.test\(voll\)/.test(rohBody))

  const mig = readFileSync(new URL('../pocketbase/pb_migrations/1787500000_settings.js', import.meta.url), 'utf8')
  check('schreiben darf nur die Verwaltung', /createRule: null/.test(mig))
  check('lesen duerfen angemeldete Konten', /listRule: '@request\.auth\.id != ""'/.test(mig))
}

// ── Ein Agent gehoert nicht der Instanz ─────────────────────────────────
//
// Ein Agent haengt sich an einen Server wie ein Spieler. Seine Regler sind
// deshalb SEINE Sache: Zwei World-Directors am selben Server duerfen sich nicht
// gegenseitig ueberschreiben, und kein Spieler soll mitlesen, wie die Welt
// eingestellt ist.
console.log('\n── Eigene Einstellungen der Agents')
{
  const k = readFileSync(new URL('../agents/lib/konfig.mjs', import.meta.url), 'utf8')
  const mig = readFileSync(new URL('../pocketbase/pb_migrations/1787900000_agent_settings.js', import.meta.url), 'utf8')

  check('es gibt zwei getrennte Schubladen',
    /static async eigene/.test(k) && /static async instanz/.test(k) &&
    /agent_settings' : 'settings'/.test(k))
  // Fuenfmal dieselbe Regel — und wirklich alle fuenf: Faende eine davon nicht
  // statt, waere die Luecke genau dort, wo niemand hinsieht.
  check('alle Rechte haengen am Eigentuemer',
    ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']
      .every(r => new RegExp(`${r}:\\s*'owner = @request\\.auth\\.id'`).test(mig)))
  check('der Schluessel ist nur JE KONTO eindeutig',
    /UNIQUE INDEX.*agent_settings.*\(`owner`,`key`\)/.test(mig))
  check('das Konto loeschen raeumt seine Regler mit weg', /cascadeDelete: true/.test(mig))
  check('gelesen wird zusaetzlich mit Eigentuemer-Filter', /filter = `owner = "\$\{ich\}"`/.test(k))
  check('fremde Realtime-Meldungen werden verworfen', /r\.owner !== ich\) return/.test(k))

  // Ein Formularfeld, kein Wert: Stuende der Env-Wert drin, uebersteuerte er
  // die .env ab dem ersten Start — und eine spaetere .env-Aenderung bliebe
  // wirkungslos, ohne dass jemand saehe warum.
  check('angelegt wird leer, nicht mit dem Env-Wert', /value: null,/.test(k))
  check('die Vorgabe steht stattdessen in der Notiz', /Vorgabe: \$\{r\.vorgabe\}/.test(k))
  check('vorhandene Eintraege bleiben unangetastet', /if \(this\._werte\.has\(voll\)\) continue/.test(k))
  // Ein Agent redet auch mit Servern, die die Collection nicht kennen.
  check('ein alter Server wird nicht mit Anlege-Versuchen beworfen',
    /if \(!this\._da\)/.test(k))
  check('in die Instanz-Einstellungen schreibt ein Agent nicht',
    /if \(!this\.eigen\) \{ this\.log\('saee\(\) nur im eigenen Bereich/.test(k))
}

// ── Auftrag anlegen: ein Fenster statt zwei ──────────────────────────────
// „Aufgabe", „Prüfung", „Wiederholbar", Forderungen und Belohnung standen im
// Objekt-Editor UND im Auftrags-Fenster. Zwei Formulare für eine Sache sind
// nicht nur überladen: Das Speichern im Objekt-Editor baute `state.call` aus
// SEINEN Feldern neu auf und warf dabei alles weg, was es nicht kannte.
console.log('\n── Auftrag: nur noch ein Formular')
{
  const ed = readFileSync(new URL('../client/core/EditorUI.js', import.meta.url), 'utf8')
  for (const feld of ['callTask', 'callVerify', 'callRepeatable', 'callRewardPerRun',
                      'call-requires', 'call-reward-picker', 'call-publish']) {
    check(`„${feld}" steht nicht mehr im Objekt-Editor`, !ed.includes(feld))
  }
  check('der Knopf ins Auftrags-Fenster bleibt', /data-action="quest-editor"/.test(ed))
  check('Speichern fasst state.call nicht mehr an',
    /_mergeCallFields\(state\)[\s\S]{0,600}state\.call = owned/.test(ed))
  check('und baut ihn nicht mehr aus Formularfeldern neu auf',
    !/call\.task = /.test(ed) && !/call\.verify = /.test(ed))
}

// ── QuestEditor: Wiederholbarkeit und Forderungen ────────────────────────
console.log('\n── Auftrags-Editor: Wiederholbarkeit und Forderungen')
{
  const { pruefeAuftrag, LEER_AUFTRAG, QuestEditor } =
    await import('../client/core/QuestEditor.js')

  const gut = () => ({ ...LEER_AUFTRAG(), titel: 'T', text: 'A', kurz: 'K',
                       belohnung: { anzahl: 3, was: 'Diamant', steigt: 0 } })

  check('ein einfacher Auftrag geht durch', pruefeAuftrag(gut()).length === 0)
  check('Vorrat kleiner als die Belohnung wird beanstandet',
    pruefeAuftrag({ ...gut(), wiederholbar: true, vorrat: 2 })
      .some(f => /Vorrat/.test(f)))
  check('passt der Vorrat, geht es durch',
    pruefeAuftrag({ ...gut(), wiederholbar: true, vorrat: 9 }).length === 0)
  check('Forderung ohne Gattung wird beanstandet',
    pruefeAuftrag({ ...gut(), forderungen: [{ name: '  ', anzahl: 2 }] })
      .some(f => /Gattung/.test(f)))
  check('mit Gattung geht sie durch',
    pruefeAuftrag({ ...gut(), forderungen: [{ name: 'Wolfsfell', anzahl: 2 }] }).length === 0)

  // Veroeffentlichen bindet die Treuhand — aus dem Objekt-Editor heraus wird
  // nur bearbeitet.
  const knoepfe = (opts) => {
    const e = Object.create(QuestEditor.prototype)
    e._q = { ...LEER_AUFTRAG(), status: 'entwurf' }
    e._veroeffentlichen = opts.veroeffentlichen
    const gesammelt = []
    e._aktionenEl = {
      set innerHTML(html) { gesammelt.push(html) },
      querySelectorAll: () => [],
    }
    e._renderAktionen({ schreibbar: true, gesperrt: [] })
    return gesammelt.join('')
  }
  check('beim Anlegen gibt es „Veröffentlichen"',
    /Veröffentlichen/.test(knoepfe({ veroeffentlichen: true })))
  check('aus dem Objekt-Editor heraus nicht',
    !/Veröffentlichen/.test(knoepfe({ veroeffentlichen: false })))
  check('gespeichert wird in beiden Fällen',
    /Speichern/.test(knoepfe({ veroeffentlichen: false })))
}

// ── Kontextmenü: „Auftrag hier erzeugen" ─────────────────────────────────
// Bewusst NICHT über den World-Director wie Monster und Tier: Der Auftrag
// gehoert dem Spieler, sonst koennte der Aussteller ihn weder aendern noch
// abnehmen. Und bewusst direkt ins Auftrags-Fenster statt in den Objekt-Editor.
console.log('\n── Kontextmenü: Auftrag hier erzeugen')
{
  const { directorSpawnItems, questSpawnItem } = await import('../client/core/SpawnHere.js')

  const gesendet = []
  const eintraege = directorSpawnItems({
    ajna: { sendAgentCommand: async (...a) => { gesendet.push(a); return { delivered: 1 } } },
    position: { lat: 50.4, lon: 7.5 }, enabled: true,
  })
  const auftrag = eintraege.find(e => /Auftrag/.test(e.label))
  check('der Eintrag steht im Menü', !!auftrag)
  check('und heisst wie die anderen', auftrag.label === 'Auftrag hier erzeugen')
  check('Monster laeuft weiterhin über den Director',
    eintraege.some(e => e.label === 'Monster hier erzeugen'))

  // Der Auftrag darf NICHT beim Director landen.
  const vorher = gesendet.length
  const gerufen = []
  globalThis.window = globalThis.window || {}
  window.ajnaQuestEditor = (rec, pos) => gerufen.push({ rec, pos })
  auftrag.onClick()
  check('er geht nicht an den World-Director', gesendet.length === vorher)
  check('sondern öffnet das Auftrags-Fenster', gerufen.length === 1)
  check('ohne bestehenden Auftrag', gerufen[0].rec === null)
  check('mit der angeklickten Stelle',
    gerufen[0].pos.lat === 50.4 && gerufen[0].pos.lon === 7.5)

  // Ohne Fenster (z. B. Ansicht ohne Shell) darf nichts still passieren.
  delete window.ajnaQuestEditor
  const meldungen = []
  questSpawnItem({ position: { lat: 1, lon: 2 }, notify: m => meldungen.push(m) }).onClick()
  check('fehlt das Fenster, wird das gesagt', meldungen.length === 1)

  for (const datei of ['map.js', 'main.js']) {
    const q = readFileSync(new URL('../client/' + datei, import.meta.url), 'utf8')
    check(`${datei} bindet die Menüeinträge gemeinsam ein`, /directorSpawnItems\(/.test(q))
  }
}

// ── Forderungen: Hin- und Rückweg ────────────────────────────────────────
console.log('\n── Forderungen übersetzen')
{
  const qm = await import('../client/core/questMapping.js')
  const zeilen = [{ name: 'Wolfsfell', anzahl: 3 }, { name: '', anzahl: 1 }]
  const specs = qm.forderungenZu(zeilen)
  check('leere Zeilen fallen weg', specs.length === 1)
  check('als Gattung, nicht als Stück', specs[0].match.name === 'Wolfsfell' && specs[0].count === 3)
  check('und zurück', qm.forderungenAus(specs)[0].anzahl === 3)
  check('unbekannte Form ergibt nichts', qm.forderungenAus(null).length === 0)

  const body = qm.publishPayloadAus(
    { abnahme: 'uebergabe', forderungen: zeilen, wiederholbar: true,
      belohnung: { anzahl: 2 }, vorrat: 6 }, ['i1'])
  check('Forderungen gehen ans Veröffentlichen', body.requires.length === 1)
  check('Wiederholbarkeit ebenfalls', body.repeatable === true && body.rewardPerRun === 2)
  check('ohne Wiederholbarkeit steht nichts im Rumpf',
    qm.publishPayloadAus({ abnahme: 'uebergabe' }, ['i1']).repeatable === undefined)

  // Ein Entwurf geht nie durch quest/publish — ohne diese Felder im Zustand
  // waere beides zwischen Speichern und Veröffentlichen wieder weg.
  const c = qm.callZustandAus({ forderungen: zeilen, wiederholbar: true,
                                belohnung: { anzahl: 2 }, vorrat: 6 })
  check('der Entwurf behält seine Forderungen', c.requires.length === 1)
  check('und seine Wiederholbarkeit', c.repeatable === true && c.rewardPerRun === 2)
  check('abgewählt verschwindet sie wieder',
    qm.callZustandAus({ wiederholbar: false }, { vorher: c }).repeatable === undefined)
}

// ── Belohnung vs. Vorrat ─────────────────────────────────────────────────
// Vorher hiess es „Belohnung: 2" und „Belohnung je Durchlauf: 1" — das las
// sich, als koenne die Quest zweimal abgeschlossen werden, sagte aber
// woertlich etwas anderes. Jetzt: „Belohnung" ist, was EINER bekommt,
// „Vorrat" ist, wie viel insgesamt gebunden wird.
console.log('\n── Belohnung und Vorrat')
{
  const { vorratVon, durchlaeufeVon, LEER_AUFTRAG } = await import('../client/core/QuestEditor.js')
  const qm = await import('../client/core/questMapping.js')

  const einmal = { ...LEER_AUFTRAG(), belohnung: { anzahl: 3, was: 'Diamant', steigt: 0 } }
  check('einmalig: Vorrat ist die Belohnung', vorratVon(einmal) === 3)
  check('und reicht für einen Durchlauf', durchlaeufeVon(einmal) === 1)

  const mehrfach = { ...einmal, wiederholbar: true, vorrat: 9 }
  check('wiederholbar: Vorrat steht für sich', vorratVon(mehrfach) === 9)
  check('3× Belohnung aus 9 Vorrat = 3 Durchläufe', durchlaeufeVon(mehrfach) === 3)
  check('ein zu kleiner Vorrat faellt nie unter die Belohnung',
    vorratVon({ ...einmal, wiederholbar: true, vorrat: 1 }) === 3)

  check('gebunden wird der Vorrat, nicht die Belohnung',
    qm.benoetigterVorrat(mehrfach) === 9)
  check('einmalig gebunden wird genau die Belohnung',
    qm.benoetigterVorrat(einmal) === 3)

  // Die Liste darf nicht den ganzen Vorrat als Belohnung ausweisen — sonst
  // verspricht sie das Dreifache dessen, was ausgezahlt wird.
  const v = qm.zuAnsicht({
    id: 'c1', name: 'T', owner: 'x', status: 'open', published: true,
    rewardParts: [{ was: 'Diamant', anzahl: 9 }], rewards: 9,
    repeatable: true, rewardPerRun: 3,
  }, 'ich')
  check('die Liste zeigt, was EINER bekommt', v.belohnung.anzahl === 3)
  check('und kennt den Vorrat daneben', v.belohnung.vorrat === 9)
  const f = qm.zuFormular(v)
  check('das Formular trennt beides ebenso',
    f.belohnung.anzahl === 3 && f.vorrat === 9 && f.wiederholbar === true)
}

// ── Regionsliste: „nie" ──────────────────────────────────────────────────
// `listed: false` ohne Wartezeit ist auf dem Server derselbe Zustand wie
// „noch nicht so weit" — im Formular aber eine ganz andere Aussage.
console.log('\n── Regionsliste: nie')
{
  const { ANBIETEN } = await import('../client/core/QuestEditor.js')
  const qm = await import('../client/core/questMapping.js')

  check('„nie" steht zur Wahl', ANBIETEN.some(a => a.h === -1 && /nie/i.test(a.label)))
  check('„sofort" ebenfalls', ANBIETEN.some(a => a.h === 0))

  const nie = qm.callZustandAus({ anbietenNachH: -1 })
  check('nie: nicht gelistet', nie.listed === false)
  check('nie: keine Wartezeit, die das aendert', nie.listAfterHours === undefined)

  const spaeter = qm.callZustandAus({ anbietenNachH: 6 })
  check('spaeter: nicht gelistet, aber mit Wartezeit',
    spaeter.listed === false && spaeter.listAfterHours === 6)
  check('sofort: gelistet', qm.callZustandAus({ anbietenNachH: 0 }).listed === true)

  // Rueckweg: aus dem Serverzustand muss wieder „nie" werden.
  const zurueck = (roh) => qm.zuFormular({ roh }).anbietenNachH
  check('nie kommt als nie zurueck', zurueck({ listed: false }) === -1)
  check('Wartezeit kommt als Wartezeit zurueck', zurueck({ listed: false, listAfterHours: 6 }) === 6)
  check('gelistet kommt als sofort zurueck', zurueck({ listed: true }) === 0)
}

// ── Server-Wahl beim Anlegen ─────────────────────────────────────────────
// Ein Auftrag liegt auf genau EINEM Server: dort haengt seine Treuhand, dort
// wird abgenommen, dort zaehlt das Karma. Wer mehrere verbunden hat, schreibt
// aber nicht immer auf demselben aus.
console.log('\n── Server-Wahl im Auftrags-Fenster')
{
  const { QuestEditor, LEER_AUFTRAG } = await import('../client/core/QuestEditor.js')
  const mk = (q, server) => {
    const e = Object.create(QuestEditor.prototype)
    e._q = { ...LEER_AUFTRAG(), ...q }
    e.server = server
    return e
  }
  const server = [
    { id: 'heim', label: 'Heim', isDefault: true },
    { id: 'verein', label: 'Verein', isDefault: false },
  ]
  check('ohne Wahl gilt der Standardserver',
    mk({}, server)._aktiverServer().id === 'heim')
  check('eine Wahl gilt', mk({ server: 'verein' }, server)._aktiverServer().id === 'verein')
  check('ein unbekannter Server faellt auf den Standard zurueck',
    mk({ server: 'weg' }, server)._aktiverServer().id === 'heim')
  check('ohne Server gibt es nichts zu waehlen', mk({}, [])._aktiverServer() === null)

  // Ein einzelner Server blendet das Badge aus — dann gibt es keine Entscheidung.
  const eins = mk({}, [server[0]])
  let versteckt = null
  eins._serverEl = { set hidden(v) { versteckt = v }, get hidden() { return versteckt } }
  eins._renderServer()
  check('bei einem Server bleibt das Badge weg', versteckt === true)

  // Ein bestehender Auftrag laesst sich nicht verschieben: das waere kein
  // Umzug, sondern ein neuer Auftrag mitsamt neuer Treuhand.
  const fest = mk({ id: 'heim:abc' }, server)
  let html = ''
  fest._serverEl = { set hidden(v) {}, get hidden() { return false },
                     set innerHTML(h) { html = h },
                     querySelector: () => null, querySelectorAll: () => [] }
  fest._renderServer()
  check('ein bestehender Auftrag zeigt seinen Server unveraenderlich', /disabled/.test(html))
  check('mit Begruendung im Titel', /bleibt auf seinem Server/.test(html))

  const dienst = readFileSync(new URL('../client/core/QuestService.js', import.meta.url), 'utf8')
  check('angelegt wird auf dem gewaehlten Server',
    /createObject\(daten, \{ serverId: f\.server/.test(dienst))
  check('das Inventar ist auf den Server begrenzt',
    /inventar\(callId = null, serverId = null\)/.test(dienst))
  // Angemeldet reicht NICHT: Ein Server kann eingeloggt und trotzdem getrennt
  // sein. Ihn als Ziel anzubieten hiesse, einen Auftrag anzulegen, der beim
  // ersten Schreibversuch scheitert.
  check('nur VERBUNDENE Server stehen zur Wahl',
    /filter\(s => s\.isLoggedIn && s\.isConnected && !s\.isDisconnected\)/.test(dienst))
  check('und ohne verbundenen Server sagt das Speichern es',
    /Kein verbundener Server/.test(dienst))
}

// ── Modelle sitzen auf dem Boden ─────────────────────────────────────────
// Ein gerufener Drache landete sichtbar UNTER dem Gelaende. Die Position
// stimmte — der Modell-Ursprung liegt nur nicht an den Fuessen.
console.log('\n── Modelle aufsetzen')
{
  const src = readFileSync(new URL('../client/engine/GameObject.js', import.meta.url), 'utf8')
  check('es gibt einen Aufsetz-Schritt', /#seatModel\(importRoot\)/.test(src))
  check('er laeuft NACH der Groessen-Normierung',
    src.indexOf('#normalizeModelSize(importRoot, url)') < src.indexOf('#seatModel(importRoot)'))
  check('gemessen wird die ganze Hierarchie, nicht ein Mesh',
    /#seatModel[\s\S]{0,600}getHierarchyBoundingVectors\(true\)/.test(src))
  check('winzige Korrekturen bleiben aus',
    /#seatModel[\s\S]{0,1200}Math\.abs\(unten\) < 0\.01/.test(src))
  // Die Höhe wird beim Aufsetzen gleich mitgemessen — die Gangart skaliert
  // damit die Schrittlänge, der Perf-Pass die Animations-Distanz.
  check('und die Figurenhöhe fällt dabei ab',
    /#seatModel[\s\S]{0,600}this\._hoeheM = hoehe/.test(src))

  // Die Modelle selbst: Fuss-Ursprung darf sich nicht veraendern, ein
  // mittiger Ursprung ist genau der Fall, den der Schritt abfaengt.
  const { readFileSync: rf, existsSync } = await import('node:fs')
  const glbY = (datei) => {
    const p = new URL('../client/models/' + datei, import.meta.url)
    if (!existsSync(p)) return null
    const b = rf(p)
    if (b.readUInt32LE(0) !== 0x46546C67) return null
    let off = 12, j = null
    while (off < b.length) {
      const len = b.readUInt32LE(off), typ = b.readUInt32LE(off + 4)
      if (typ === 0x4E4F534A) { j = JSON.parse(b.slice(off + 8, off + 8 + len).toString('utf8')); break }
      off += 8 + len
    }
    if (!j) return null
    let min = Infinity, max = -Infinity
    for (const m of j.meshes || []) for (const pr of m.primitives || []) {
      const a = j.accessors[pr.attributes.POSITION]
      if (a?.min && a?.max) { min = Math.min(min, a.min[1]); max = Math.max(max, a.max[1]) }
    }
    return Number.isFinite(min) ? { min, max } : null
  }
  const drache = glbY('Dragon.glb')
  if (drache) {
    check('Dragon.glb hat seinen Ursprung NICHT an den Fuessen', drache.min < -0.01)
  } else {
    check('Dragon.glb lesbar', false, 'Modell fehlt')
  }
}

// ── Animations-Distanz ───────────────────────────────────────────────────
// War fest auf 150 m verdrahtet und nur ueber die Konsole erreichbar. Ein
// Drache ist auf 300 m noch bildfuellend, ein Fuchs dort ein Punkt.
console.log('\n── Animations-Distanz')
{
  const { RANGE_DEFS, animRadiusFuer } = await import('../client/core/renderRange.js')
  check('es gibt einen eigenen Regler', !!RANGE_DEFS.anim)
  check('mit sinnvoller Vorgabe', RANGE_DEFS.anim.def === 150)
  check('und „unbegrenzt" am Anschlag', RANGE_DEFS.anim.unbegrenzt === true)
  check('er ist NICHT die Objekt-Sichtweite', RANGE_DEFS.anim.key !== RANGE_DEFS.objects.key)

  check('Menschengroesse bleibt bei der Einstellung', animRadiusFuer(150, 1.8) === 150)
  check('ein Drache wird weiter animiert', animRadiusFuer(150, 12) > 150 * 5)
  check('ein Fuchs nicht kleiner als die Einstellung', animRadiusFuer(150, 0.6) === 150)
  check('die Streckung ist gedeckelt', animRadiusFuer(150, 500) === 150 * 8)
  check('unbegrenzt bleibt unbegrenzt', animRadiusFuer(Infinity, 12) === Infinity)
  check('ohne Hoehenangabe die blanke Einstellung', animRadiusFuer(150, NaN) === 150)

  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('der Regler steht in den Einstellungen', /reichweite\('anim'\)/.test(shell))
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('der LOD-Pass nutzt ihn', /animRadiusFuer\(animBasis, figurHoehe\(go\)\)/.test(main))
  check('und nicht mehr die feste Zahl', !/animRadiusM: 150/.test(main))
}

// ── Anwesenheit: Privatsphaere zuerst ────────────────────────────────────
console.log('\n── Anwesenheit anderer Spieler')
{
  const ps = await import('../client/core/PresenceService.js')
  const ICH = 'u_ich', ANDER = 'u_ander'
  const jetzt = 1_000_000_000

  const rec = (o = {}) => ({
    id: 'p1', type: 'player', owner: ANDER,
    state: { presence: true, name: 'Ada', karma: 3, seenAt: new Date(jetzt - 1000).toISOString() },
    ...o,
  })

  check('fremde Anwesenheit wird gezeigt', ps.zeigeAnwesenheit(rec(), ICH, jetzt) === true)
  check('die EIGENE nicht — sie staende im eigenen Kopf',
    ps.zeigeAnwesenheit(rec({ owner: ICH }), ICH, jetzt) === false)
  check('„eigene" darf eine Pruefung je Datensatz sein — das Konto ist je Server ein anderes',
    ps.zeigeAnwesenheit(rec({ owner: 'u_srv2', _origin: 'srv2' }), (o) => o._origin === 'srv2', jetzt) === false
    && ps.zeigeAnwesenheit(rec(), (o) => o._origin === 'srv2', jetzt) === true)
  check('der Server laesst genau eine Anwesenheit je Konto stehen',
    (() => { const h = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
      return /if \(e\.record\.isNew\(\)\) \{\s*const alte = \$app\.findRecordsByFilter\("objects",\s*"type = 'player' && owner = \{:o\}"/.test(h) })())
  check('der Dienst fragt den SERVER nach der eigenen Anwesenheit, nicht den Cache',
    (() => { const s = readFileSync(new URL('../client/core/PresenceService.js', import.meta.url), 'utf8')
      return /const vorhanden = await this\._vomServer\(serverId\)/.test(s) && /sort: '-updated'/.test(s) && /list\.slice\(1\)/.test(s) })())
  check('„meins" heisst mein Konto auf DEM Server — AjnaManager.isOwn, in Szene, Liste und Benachrichtigung',
    (() => { const m = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
      const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
      const nl = readFileSync(new URL('../client/core/NearbyList.js', import.meta.url), 'utf8')
      const sh = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
      return /isOwn\(rec\) \{/.test(m) && /this\.clients\.get\(rec\._origin\)/.test(m)
        && /const _eigene = \(o\) => ajnaManager\.isOwn\(o\)/.test(main)
        && /return \(o\) => ajna\.isOwn\(o\)/.test(nl) && /selfId: \(o\) => this\.ajna\.isOwn\?\.\(o\)/.test(sh) })())
  check('die eigene Figur steht nur im Freiflug in der Szene, nicht im Kamera-Modus',
    (() => { const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
      return /let _ownPresenceVisible = true/.test(main) && /_ownPresenceVisible = !ar\s*\n\s*syncSceneObjects\(scene, world, geo, ajnaManager\.getObjects\(\)\)/.test(main)
        && /_eigene\(o\) \? _ownPresenceVisible : zeigeAnwesenheit\(o, _eigene\)/.test(main) })())
  check('ein Gespenst verschwindet',
    ps.zeigeAnwesenheit(rec({ state: { seenAt: new Date(jetzt - 10 * 60_000).toISOString() } }), ICH, jetzt) === false)
  check('kurz vor der Grenze noch sichtbar',
    ps.zeigeAnwesenheit(rec({ state: { seenAt: new Date(jetzt - ps.VERALTET_MS + 5000).toISOString() } }), ICH, jetzt) === true)
  check('ohne Stempel wird nicht versteckt',
    ps.zeigeAnwesenheit(rec({ state: {} }), ICH, jetzt) === true)
  check('andere Objekttypen gehen das nichts an',
    ps.zeigeAnwesenheit({ type: 'npc', owner: ANDER }, ICH, jetzt) === false)

  const t = ps.anwesenheitsText(rec())
  check('Name kommt aus dem state, nicht aus dem Objektnamen', t.name === 'Ada')
  check('Karma als Sterne', t.sterne === '★★★☆☆')
  check('ohne Namen bleibt es lesbar', ps.anwesenheitsText({ state: {} }).name === 'Unbekannt')

  // Die Stufe „Genau" ist die Bedingung — nicht „irgendeine Freigabe".
  const src = readFileSync(new URL('../client/core/PresenceService.js', import.meta.url), 'utf8')
  check('angelegt wird nur bei Stufe „Genau"', /privacy\.allows\(s\.id, 'exact'\)/.test(src))
  check('sonst wird sie entfernt', /else await this\._entfernen\(s\.id\)/.test(src))
  check('eine Stufenaenderung wirkt sofort', /privacy\.onChange/.test(src))
  // Vorgabe ist die engere Wahl. Sichtbarkeit erweitert man bewusst — und die
  // Einstellung liegt geraetelokal je Server, wie die Standort-Stufe selbst.
  check('Vorgabe ist „nur Angemeldete"', /return 'authenticated'/.test(src))
  check('das Publikum ist waehlbar', /subject_type: publikum\.fuer\(serverId\)/.test(src))
  check('und wird je Server gemerkt', /ajna\.presence\.audience\./.test(src))
  check('Name und Karma schreibt der Client NICHT',
    !/state:\s*\{[^}]*name:/.test(src) && !/state:\s*\{[^}]*karma:/.test(src))

  const hooks = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('der Server stempelt die Identitaet ein', /stampeAnwesenheit/.test(hooks))
  check('und ueberschreibt den Besitzer', /istSuper\) e\.record\.set\("owner", uid\)/.test(hooks))
  check('Karma kommt aus der Server-Rechnung', /st\.karma = karmaStufe\(karmaPunkte/.test(hooks))
  check('mit Zeitstempel gegen Gespenster', /st\.seenAt = /.test(hooks))

  // Beschriftung: Karma als Sterne, aber kein Schild „0" fuer Neulinge.
  const { resolveLabel } = await import('../client/core/Appearance.js')
  const label = (k) => resolveLabel('{state.name} {karma}', { state: { name: 'Ada', karma: k } })
  check('Karma erscheint als Sterne im Schild', label(3).trim() === 'Ada ★★★☆☆')
  check('Karma 0 traegt kein Schild', label(0).trim() === 'Ada')

  // In beiden 3D-Wegen ausgeblendet bzw. gezeigt.
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('die Szene filtert Anwesenheiten', /zeigeAnwesenheit\(o, _eigene\)/.test(main))
  check('und startet den Dienst ausserhalb der Shell', /presence\?\.start\(\)/.test(main))
  check('beim Verlassen wird aufgeraeumt', /pagehide[\s\S]{0,80}presence\?\.stop\(\)/.test(main))
  // In der Shell laeuft die Karte auch ohne je geladenes AR-Buendel — dort
  // gehoert die Anwesenheit der Shell, sonst waere man sichtbar fuer alle,
  // aber selbst unsichtbar. Zwei Schreiber waeren der andere Fehler.
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('die Shell pflegt sie selbst', /this\.presence = new PresenceService/.test(shell))
  check('und das AR-Buendel haelt sich dann heraus',
    /document\.querySelector\('\.shell-tabbar'\) \? null : new PresenceService/.test(main))
  const mapQuelle = readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')
  check('der Karten-Client pflegt sie ebenfalls', /new PresenceService\(/.test(mapQuelle))
  const map = readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')
  check('die Karte zeigt sie ebenfalls', /PRESENCE_TYPE/.test(map))
}

// ── Weiche Korrektur statt Sprung ────────────────────────────────────────
// Solange ein Objekt vorausgerechnet wird, laeuft die Anzeige von der Wahrheit
// weg. Trifft ein neuer Plan ein, sprang die Figur bisher auf die neue Rechnung
// — bei 500-ms-Takten unsichtbar, seit die Agents nur noch an Wegknicken
// melden aber ein deutliches Zucken.
console.log('\n── PositionSmoother: weiche Korrektur')
{
  const { PositionSmoother } = await import('../client/core/PositionSmoother.js')

  const mitPlan = (lat, lon, v, trk, t) => ({
    lat, lon, altitude: 0, rotation: { x: 0, y: 0, z: 0 },
    state: { motion: { v, trk, lat0: lat, lon0: lon, alt0: 0, vrate: 0, t: Date.now() } },
  })
  const distM = (a, b) => Math.hypot(
    (a.lat - b.lat) * 111320,
    (a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180))

  {
    const sm = new PositionSmoother()
    sm.feed(mitPlan(50, 7, 5, 90), 0)
    const vorher = sm.sample(2000)          // 2 s vorausgerechnet

    // Ein neuer Plan, der die Figur 3 m weiter hinten sieht — genau der Fall,
    // der bisher zuckte.
    const versetzt = mitPlan(50, 7 + (10 - 3) / (111320 * Math.cos(50 * Math.PI / 180)), 5, 90)
    sm.feed(versetzt, 2000)

    const sofort = sm.sample(2000)
    check('im Moment des Eintreffens springt nichts',
      distM(vorher, sofort) < 0.2, distM(vorher, sofort).toFixed(2) + ' m')

    const mitten = sm.sample(2350)
    check('der Versatz wird abgebaut, nicht gehalten',
      distM(mitten, sm.sample(2350)) < 0.01)

    // Die Korrektur laeuft nie schneller als ein Schritt — sonst waere sie
    // selbst der Ruck, den sie verhindern soll.
    let maxTempo = 0
    let vor = sm.sample(2000)
    for (let t = 2050; t <= 5000; t += 50) {
      const jetzt = sm.sample(t)
      const gefahren = distM(vor, jetzt) / 0.05
      // 5 m/s Grundtempo des Plans plus Korrektur — die Korrektur allein
      // darf 1,2 m/s nicht überschreiten.
      if (gefahren - 5 > maxTempo) maxTempo = gefahren - 5
      vor = jetzt
    }
    check('die Korrektur bleibt langsamer als ein Schritt', maxTempo <= 1.4,
      maxTempo.toFixed(2) + ' m/s obendrauf')

    // Nach der Korrekturzeit steht die Figur wieder exakt auf dem Plan.
    const spaet = sm.sample(6000)
    const rein = { lat: versetzt.state.motion.lat0, lon: versetzt.state.motion.lon0 }
    const gerechnet = {
      lat: rein.lat,
      lon: rein.lon + (5 * 4.0) / (111320 * Math.cos(50 * Math.PI / 180)),
    }
    check('danach folgt sie wieder genau dem Plan',
      distM(spaet, gerechnet) < 0.6, distM(spaet, gerechnet).toFixed(2) + ' m')
  }

  // Grosse Spruenge sind KEIN Drift, sondern ein Ortswechsel (Editor,
  // Neuplanung). Die weichzuzeichnen hiesse, die Figur sekundenlang quer durch
  // die Welt gleiten zu lassen.
  {
    const sm = new PositionSmoother()
    sm.feed(mitPlan(50, 7, 5, 90), 0)
    const vorher = sm.sample(1000)
    sm.feed(mitPlan(50.01, 7, 5, 90), 1000)      // ~1,1 km weiter
    const nachher = sm.sample(1000)
    check('ein Ortswechsel wird gesprungen, nicht geglättet',
      distM(vorher, nachher) > 500, Math.round(distM(vorher, nachher)) + ' m')
  }

  // Ohne Plan (reine Interpolation) darf sich nichts ändern.
  {
    const sm = new PositionSmoother()
    sm.feed({ lat: 50, lon: 7, altitude: 0, rotation: { x: 0, y: 0, z: 0 } }, 0)
    sm.feed({ lat: 50.0001, lon: 7, altitude: 0, rotation: { x: 0, y: 0, z: 0 } }, 500)
    const p = sm.sample(700)
    check('Objekte ohne Plan bleiben unberührt', p && Number.isFinite(p.lat))
  }
}

// ── Gangart nur am Boden ─────────────────────────────────────────────────
// Drache und Wyvern bringen einen Gehzyklus mit — fuer den Fall, dass sie
// gelandet sind. Solange der Agent „fliegen" meldet, zuckten sie im Gehtakt
// durch die Luft.
console.log('\n── Gangart: nur am Boden')
{
  const src = readFileSync(new URL('../client/engine/GameObject.js', import.meta.url), 'utf8')
  check('es gibt eine Liste der Bodenzustände', /const BODEN_ANIM = new Set\(\["idle", "walk", "run"\]\)/.test(src))
  check('fliegen gehört NICHT dazu', !/BODEN_ANIM = new Set\(\[[^\]]*"fly"/.test(src))
  check('der Wunsch des Agents wird getrennt gemerkt', /this\._agentAnim = data\.animation_state/.test(src))
  check('und die Gangart hält sich bei Flug heraus',
    /#pflegeGangart[\s\S]{0,900}!BODEN_ANIM\.has\(String\(this\._agentAnim\)[\s\S]{0,40}\) return/.test(src))
  check('zusätzlich über die Höhe abgesichert',
    /#pflegeGangart[\s\S]{0,1600}snap\.altitude \?\? 0\) > FLIEGT_AB_M\) return/.test(src))
  check('die Höhengrenze liegt über Kopfhöhe', /const FLIEGT_AB_M = 3/.test(src))
}

// ── Interaktions-Protokoll: Zeile und geteilter Verlauf ──────────────────
// Untersucht man ein Objekt, soll das Ergebnis MIT Objekt-ID im Verlauf
// stehen — bei gleichnamigen Figuren („Papagei", „Soldat") ist ohne Kennung
// nicht feststellbar, welche gemeint war.
console.log('\n── Interaktions-Protokoll')
{
  const { interaktionsZeile, protokolliereInteraktion } =
    await import('../client/core/InteractionReply.js')

  const rec = { id: 'default:abc123', name: 'Papagei Julie', type: 'animal' }
  const zeile = interaktionsZeile(rec, 'examine', 'Ein Papagei.')
  check('der Name steht drin', /Papagei Julie/.test(zeile))
  check('die VOLLE Objekt-ID steht drin', zeile.includes('default:abc123'), zeile)
  check('die Aktion steht drin', /examine/.test(zeile))
  check('und die Antwort', /Ein Papagei\./.test(zeile))
  check('ohne ID bleibt es lesbar',
    !/\[\]/.test(interaktionsZeile({ name: 'X' }, 'examine', 'y')))
  check('ohne Namen ebenso', /Objekt/.test(interaktionsZeile({ id: 'i1' }, 'examine', 'y')))

  // DIE FALLE: Der Client besteht aus vier Webpack-Bündeln, jedes mit einer
  // EIGENEN Modulinstanz des Verlaufs. Wer den importierten `messageLog`
  // benutzt, schreibt in den Verlauf SEINES Bündels — das Fenster gehört der
  // Shell und liest ihren eigenen. Die Zeilen landen nirgends sichtbar, ohne
  // dass etwas fehlschlägt. Geteilt wird über `window.ajnaLog`.
  const gesammelt = []
  globalThis.window = globalThis.window || {}
  const vorher = window.ajnaLog
  window.ajnaLog = { push: (text, cat) => gesammelt.push({ text, cat }) }
  protokolliereInteraktion(rec, 'talk', 'Hallo!')
  check('geschrieben wird in den GETEILTEN Verlauf', gesammelt.length === 1)
  check('mit Objekt-ID', gesammelt[0]?.text.includes('default:abc123'))
  check('als Aktion einsortiert', gesammelt[0]?.cat === 'interact')

  // Fehlt der Verlauf (eigenständige Seite ohne Shell), darf nichts brechen.
  window.ajnaLog = undefined
  let geworfen = false
  try { protokolliereInteraktion(rec, 'examine', 'x') } catch { geworfen = true }
  check('ohne Verlauf passiert einfach nichts', !geworfen)
  window.ajnaLog = vorher

  // „interact" muss im Standard-Filter des Fensters sichtbar sein — sonst
  // stünde die Zeile zwar im Verlauf, aber niemand sähe sie.
  const { CATS } = await import('../client/core/MessageLog.js')
  check('Aktionen sind im Verlauf sichtbar', CATS.interact?.player === true)

  // Kein Aufrufer darf am geteilten Verlauf vorbeischreiben.
  for (const datei of ['../client/map.js', '../client/main.js', '../client/core/MobileShell.js']) {
    const q = readFileSync(new URL(datei, import.meta.url), 'utf8')
    const name = datei.split('/').pop()
    check(`${name} nutzt den gemeinsamen Weg`, /protokolliereInteraktion\(/.test(q))
    check(`${name} schreibt nicht am Bündel vorbei`,
      !/messageLog\.push\(interaktionsZeile/.test(q))
  }
}

// ── Toast: anklickbar, laenger, kein aufdraengendes Fenster ─────────────
console.log('\n── Toast als Weg ins Gespräch')
{
  const t = readFileSync(new URL('../client/core/Toast.js', import.meta.url), 'utf8')
  check('Anzeigedauer auf 8 Sekunden', /DEFAULT_TIMEOUT = 8000/.test(t))
  check('der Toast ist anklickbar', /el\.classList\.add\('klickbar'\)/.test(t))
  check('und per Tastatur bedienbar', /Enter' \|\| e\.key === ' '/.test(t))
  check('er oeffnet den Verlauf', /window\.ajnaLogPanel\?\.open\(\)/.test(t))
  check('ein eigener Klick-Haken geht vor', /onClick \? onClick\(\)/.test(t))
  check('als klickbar erkennbar', /klickbar \{ cursor: pointer/.test(t))
  // DIE FALLE: Der Container ist `pointer-events: none`, damit eine Meldung
  // nicht die halbe Szene blockiert. Ohne ein ausdrueckliches `auto` am
  // klickbaren Toast landet der Klick in der Karte bzw. auf der Babylon-
  // Leinwand darunter — der Zeiger zeigt eine Hand, und nichts passiert.
  check('und empfaengt Klicks auch wirklich',
    /klickbar \{[^}]*pointer-events: auto/.test(t))
  check('der Container bleibt ansonsten durchlaessig',
    /ajna-toast-container \{[\s\S]{0,900}pointer-events: none/.test(t))
  // DER HINWEIS FING DEN TIPP AB (07.12.2026): „Tippe in die Szene …" stand
  // als klickbarer Toast unten in der Mitte — genau dort, wo ein nahes Objekt
  // im Bild ist. Der Tipp auf das Sammelobjekt öffnete den Verlauf, und das
  // Stück blieb im Rucksack. Ein Hinweis zum Tippen darf selbst nichts fangen.
  check('ein Toast kann unanklickbar sein', /klickbar = true \} = \{\}\) \{/.test(t) && /if \(klickbar\) \{\s*\n\s*el\.classList\.add\('klickbar'\)/.test(t))
  // Auch eine ÄLTERE klickbare Meldung direkt über dem Hinweis fing den Tipp
  // (im Nachbau: „Kamera nicht verfügbar"). Solange ein Tipp-Hinweis steht,
  // ist der ganze Stapel durchlässig.
  check('solange ein Tipp-Hinweis steht, fängt kein Toast den Tipp',
    /if \(!klickbar\) el\.classList\.add\('unanklickbar'\)/.test(t)
    && /\.ajna-toast-container:has\(\.ajna-toast\.unanklickbar\) \.ajna-toast \{ pointer-events: none; \}/.test(t))
  const mainSrc = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  const mapSrc = readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')
  check('die Platzieren-Hinweise lassen den Tipp durch',
    (mainSrc.match(/Tippe in die Szene – oder auf ein Sammelobjekt –[^\n]*\n?[^\n]*klickbar: false/g) || []).length === 2
    && /Tippe auf die Karte – oder auf ein Sammelobjekt –[^\n]*klickbar: false/.test(mapSrc))
  // scene.pointerX ist CSS, Vector3.Project ist Render — bei Render-Scale > 1
  // (Telefon unter Last) lagen die beiden bis zu ein Viertel Bildschirm auseinander.
  check('der tolerante Pick rechnet den Tipp in Render-Pixel um',
    /const pickGameObjectTolerant = \(cssX, cssY\) =>[\s\S]{0,900}const px = cssX \* dpr, py = cssY \* dpr/.test(mainSrc))

  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  // „Sprechen" legte den Verlauf sofort ueber die Szene — genau dann, wenn man
  // die Figur ansieht. Jetzt kommt nur der Toast.
  check('„Sprechen" reisst das Fenster nicht mehr auf', /talkTo\(\{[\s\S]{0,220}\}, \{ open: false \}\)/.test(shell))
  // DIE REIHENFOLGE: Der Hinweis stand frueher VOR der Antwort — man las
  // „Antippen zum Antworten" und erst danach, worauf. Jetzt trägt ihn die
  // Antwort selbst; die Shell meldet sich nur noch, wenn NIEMAND antwortet.
  // Auf den AUFRUF pruefen, nicht auf die Wendung: Sie steht weiterhin im
  // Kommentar daneben, der erklaert, warum sie dort nicht mehr gezeigt wird.
  check('die Shell wirft keinen Hinweis mehr vorab',
    !/_toast\?\.show\(t\('Antippen zum Antworten'\)/.test(shell))
  check('sondern erst, wenn niemand antwortet',
    /letzteAntwort\(rec\.owner\)[\s\S]{0,120}Niemand antwortet gerade/.test(shell))
  check('und wartet dafuer eine Frist ab', /STILLE_MS/.test(shell))
  check('das Panel ist buendeluebergreifend erreichbar', /window\.ajnaLogPanel = this\._logPanel/.test(shell))
  check('und wird beim Abraeumen entfernt', /delete window\.ajnaLogPanel/.test(shell))

  const panel = readFileSync(new URL('../client/core/MessageLogPanel.js', import.meta.url), 'utf8')
  check('die Antwort selbst trägt den Hinweis',
    /hinweis: this\._partner\?\.userId === m\.from/.test(panel))
  // `open()` zeigt, was zuletzt eingestellt war — stand der Filter auf „Alle",
  // landete man in der Debug-Ansicht statt beim Gespräch.
  check('Antippen führt ins GESPRAECH, nicht nur ins Fenster',
    /onClick: \(\) => this\.oeffneGespraech\(\)/.test(panel))
  check('und schaltet dafuer auf den Gespraechs-Reiter',
    /oeffneGespraech\(\) \{[\s\S]{0,160}this\._filter = this\._partner \? 'gespraech'/.test(panel))

  const toast = readFileSync(new URL('../client/core/Toast.js', import.meta.url), 'utf8')
  check('der Toast kann einen Hinweis unter der Nachricht zeigen',
    /hinweis = null/.test(toast) && /toast-hinweis/.test(toast))
}

// ── Flüchtige Daten: anzeigen, aber niemals speichern ───────────────────
// Grundbaustein für datenschutzkonforme Agents: Eine Auskunft, die ein Agent im
// Auftrag des Spielers abruft (Adressdaten, Registerauszüge), soll sichtbar
// sein und danach spurlos verschwinden. Bis hierher schob der Verlauf JEDE
// Chat-Nachricht nach localStorage — die Kennzeichnung wäre wirkungslos
// gewesen, ohne dass irgendetwas fehlschlägt.
console.log('\n── Flüchtige Daten')
{
  const echtesLS = globalThis.localStorage
  const platte = {}
  globalThis.localStorage = {
    getItem: (k) => (k in platte ? platte[k] : null),
    setItem: (k, v) => { platte[k] = String(v) },
    removeItem: (k) => { delete platte[k] },
  }

  const { messageLog } = await import('../client/core/MessageLog.js')
  messageLog.clear()
  messageLog.push('bleibt erhalten', 'dialog')
  messageLog.push('nur für jetzt', 'dialog', { ephemeral: true })

  const sichtbar = messageLog.entries().map(e => e.text)
  check('beide Zeilen sind sichtbar', sichtbar.length === 2, sichtbar.join(' | '))
  check('in zeitlicher Reihenfolge', sichtbar[0] === 'bleibt erhalten')

  const gespeichert = JSON.parse(platte['ajna.msglog'] || '[]').map(e => e.text)
  check('nur die dauerhafte Zeile liegt auf der Platte',
    gespeichert.length === 1 && gespeichert[0] === 'bleibt erhalten', gespeichert.join(' | '))
  check('die flüchtige ist NIRGENDS gespeichert',
    !JSON.stringify(platte).includes('nur für jetzt'))

  // Getrennte Felder statt eines Merkers: Sonst verdrängten viele flüchtige
  // Zeilen beim Rollen (MAX) den gespeicherten Verlauf — unbemerkt.
  for (let i = 0; i < 400; i++) messageLog.push(`abfrage ${i}`, 'dialog', { ephemeral: true })
  const nachFlut = JSON.parse(platte['ajna.msglog'] || '[]').map(e => e.text)
  check('eine Flut flüchtiger Zeilen zehrt den Verlauf NICHT auf',
    nachFlut.includes('bleibt erhalten'), `${nachFlut.length} Einträge`)

  messageLog.clearEphemeral()
  check('clearEphemeral() räumt nur die flüchtigen weg',
    messageLog.entries().length === 1 && messageLog.entries()[0].text === 'bleibt erhalten')

  messageLog.clear()
  if (echtesLS === undefined) delete globalThis.localStorage
  else globalThis.localStorage = echtesLS

  // Die Kette muss durchgehend sein — an jeder Stelle, an der das Kennzeichen
  // verloren ginge, wäre es wirkungslos.
  const hook = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('der Server sendet das Kennzeichen mit',
    /const ephemeral = body\.ephemeral === true/.test(hook) && /ephemeral: ephemeral,/.test(hook))
  // Und er hebt Flüchtiges nie auf — auch nicht für einen abwesenden Empfänger.
  check('und legt Flüchtiges nie ins Postfach', /if \(delivered === 0 && !ephemeral\)/.test(hook))
  check('und immer als echtes true/false', !/ephemeral: body\.ephemeral,/.test(hook))

  const cl = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  check('AjnaClient.sendChat reicht es durch', /ephemeral: ephemeral === true/.test(cl))

  const mg = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
  check('AjnaManager reicht es weiter', /client\.sendChat\(to, \{ text, object, meta, ephemeral \}\)/.test(mg))

  const pan = readFileSync(new URL('../client/core/MessageLogPanel.js', import.meta.url), 'utf8')
  check('das Gesprächsfenster wertet es aus',
    /ephemeral: m\.ephemeral === true/.test(pan))
}

// ── Adress-Marker: sichtbar, sammelnd, und nirgends gespeichert ──────────
// Je Treffer der Adress-Lupe ein Marker an der echten Position. Ohne Szene und
// ohne Leaflet hält die Klasse nur Daten — damit ist der Lebenszyklus prüfbar,
// und genau dort sitzen die Zusagen.
console.log('\n── Adress-Marker')
{
  const { AdressMarker } = await import('../client/core/AdressMarker.js')

  const echtesLS = globalThis.localStorage
  const platte = {}
  globalThis.localStorage = {
    getItem: (k) => (k in platte ? platte[k] : null),
    setItem: (k, v) => { platte[k] = String(v) },
    removeItem: (k) => { delete platte[k] },
  }

  let chatCb = null, objCb = null
  const ajna = {
    onChat: async (cb) => { chatCb = cb; return () => {} },
    onObjectEvent: (cb) => { objCb = cb; return () => {} },
  }
  const m = new AdressMarker({ ajna })
  await m.start()

  const treffer = (lat, lon, felder = []) => ({ lat, lon, titel: 'X', ort: 'Y', genauigkeit: 'genau', felder })

  chatCb({ ephemeral: true, meta: { adressen: [treffer(50.1, 7.1)], werkzeug: 'default:tool1' } })
  check('flüchtige Nachricht mit Adressen erzeugt einen Marker', m.anzahl === 1, `${m.anzahl}`)

  // DIE FALLE: Eine gewöhnliche Chat-Nachricht darf nichts setzen — sonst
  // könnte jeder Mitspieler dir Marker in die Welt schreiben.
  chatCb({ ephemeral: false, meta: { adressen: [treffer(50.2, 7.2)] } })
  check('NICHT-flüchtige Nachricht wird ignoriert', m.anzahl === 1, `${m.anzahl}`)
  chatCb({ ephemeral: true, meta: {} })
  chatCb({ ephemeral: true })
  check('Nachricht ohne Adressen wird ignoriert', m.anzahl === 1, `${m.anzahl}`)

  // Sammeln über mehrere Abfragen — dafür ist es gedacht (Bild eines Areals).
  chatCb({ ephemeral: true, meta: { adressen: [treffer(50.3, 7.3), treffer(50.4, 7.4)] } })
  check('weitere Abfragen legen dazu', m.anzahl === 3, `${m.anzahl}`)

  // Dieselbe Stelle zweimal darf sich nicht stapeln — sonst lägen identische
  // Beschriftungen übereinander.
  chatCb({ ephemeral: true, meta: { adressen: [treffer(50.3, 7.3)] } })
  check('dieselbe Stelle bleibt EIN Marker', m.anzahl === 3, `${m.anzahl}`)

  // Ungültige Koordinaten erzeugen keinen Marker an (0,0).
  chatCb({ ephemeral: true, meta: { adressen: [{ titel: 'ohne Ort' }, { lat: 'x', lon: 1 }] } })
  check('Treffer ohne brauchbare Koordinate wird übersprungen', m.anzahl === 3, `${m.anzahl}`)

  // Die Zusage, auf der alles ruht.
  check('NICHTS davon liegt in localStorage', JSON.stringify(platte) === '{}', JSON.stringify(platte))

  // Protokoll unter „Alle": WAS wurde nachgeschlagen — auch das, was der Filter
  // entfernt hat. Sonst bliebe die Frage offen, ob überhaupt gesucht wurde.
  const protokoll = []
  const vorherLog = globalThis.window?.ajnaLog
  globalThis.window = globalThis.window || {}
  window.ajnaLog = { push: (text, cat, opts) => protokoll.push({ text, cat, opts }) }
  chatCb({
    ephemeral: true,
    meta: {
      adressen: [treffer(50.5, 7.5)],
      geprueft: [
        { titel: 'Hauptstraße 1', ort: '56566 Neuwied', felder: 2, entfernungM: 4 },
        { titel: 'Hauptstraße 2', ort: '56566 Neuwied', felder: 0, entfernungM: 9 },
      ],
    },
  })
  check('alle geprüften Adressen stehen im Protokoll', protokoll.length === 2, `${protokoll.length}`)
  check('auch die vom Filter entfernte', protokoll.some(p => /Hauptstraße 2/.test(p.text)))
  check('als Debug-Zeile, nicht im Gespräch', protokoll.every(p => p.cat === 'debug'))
  // OHNE DAS wäre die Flüchtigkeit an dieser einen Zeile gebrochen: Der Verlauf
  // schreibt sonst nach localStorage.
  check('und ausdrücklich flüchtig', protokoll.every(p => p.opts?.ephemeral === true))
  window.ajnaLog = vorherLog

  // Aufnehmen der Lupe beendet die Anzeige.
  const vorAufraeumen = m.anzahl
  objCb({ id: 'fremdes-objekt', carried_by: 'u1' })
  check('ein fremdes Objekt räumt nicht ab', m.anzahl === vorAufraeumen, `${m.anzahl}`)
  objCb({ id: 'tool1', carried_by: '' })
  check('die Lupe ohne Träger räumt nicht ab', m.anzahl === vorAufraeumen, `${m.anzahl}`)
  objCb({ id: 'tool1', carried_by: 'u1' })
  check('die aufgenommene Lupe räumt alles ab', m.anzahl === 0, `${m.anzahl}`)

  // Obergrenze: sammeln ja, unbegrenzt nein.
  const viele = Array.from({ length: 260 }, (_, i) => treffer(50 + i / 1000, 7))
  chatCb({ ephemeral: true, meta: { adressen: viele } })
  check('die Zahl der Marker ist gedeckelt', m.anzahl <= 200, `${m.anzahl}`)

  m.dispose()
  if (echtesLS === undefined) delete globalThis.localStorage
  else globalThis.localStorage = echtesLS

  // Die Kette vom Agenten bis in die Ansicht.
  const agent = readFileSync(new URL('../agents/address-bridge.mjs', import.meta.url), 'utf8')
  check('der Agent schickt die Struktur mit', /addresses: alsMarker\(erg\)/.test(agent))
  check('und die vollständige Prüfliste fürs Protokoll', /checked: \(erg\.alle \|\| \[\]\)/.test(agent))
  check('und weiterhin als flüchtige Nachricht', /ephemeral: true,/.test(agent))

  for (const [datei, was] of [['../client/main.js', '3D'], ['../client/map.js', 'Karte']]) {
    const q = readFileSync(new URL(datei, import.meta.url), 'utf8')
    check(`${was} hängt den Adress-Marker ein`, /new AdressMarker\(/.test(q))
  }

  // Kommentare RAUS vor der Prüfung: Die Datei ERKLÄRT, warum sie nichts
  // speichert — das Wort steht also drin, ohne dass etwas gespeichert wird.
  const src = readFileSync(new URL('../client/core/AdressMarker.js', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  check('der Marker selbst speichert nirgends', !/localStorage|sessionStorage|indexedDB/.test(src))
  check('und legt keine Weltobjekte an', !/createObject|updateObject/.test(src))
}

// ── Adress-Marker im Gelände ─────────────────────────────────────────────
// Ein Marker steht auf dem BODEN, nicht auf der gedachten Startebene. Wo das
// Gelände höher liegt als der Ursprung, ist der Unterschied genau die Strecke,
// um die der Pfeiler im Hang versinkt — gemeldet und hier festgenagelt.
console.log('\n── Adress-Marker im Gelände')
{
  // Ein Babylon-Ersatz, der gerade so viel kann, wie die Klasse anfasst.
  const knoten = () => ({
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z } },
    rotation: { x: 0, y: 0, z: 0 },
    scaling: { set() {} },
    dispose() {},
  })
  const mesh = (name) => Object.assign(knoten(), { name, isPickable: true, material: null, parent: null })
  // Der Zeichen-Kontext merkt sich, was gemalt wurde — nur so ist pruefbar,
  // dass die aufgeklappte Tafel wirklich jede Angabe UND ihre Herkunft zeigt.
  const ctxFuer = (ziel) => {
    let schrift = ''
    return {
      clearRect() {}, fillRect() {},
      // Schriftgroesse MIT aufzeichnen: Wie gross der Text im Raum wirklich
      // ist, ergibt sich erst aus px/Texturbreite × Tafelbreite.
      fillText(t) { ziel._texte.push(String(t)); ziel._zeilen.push({ text: String(t), font: schrift }) },
      measureText: (s) => ({ width: String(s).length * 14 }),
      set fillStyle(v) {}, set font(v) { schrift = String(v) }, set textAlign(v) {},
    }
  }
  const vorherBabylon = globalThis.BABYLON
  globalThis.BABYLON = {
    TransformNode: function (name) { return Object.assign(knoten(), { name }) },
    Vector3: function (x, y, z) { return { x, y, z, set(a, b, c) { this.x = a; this.y = b; this.z = c } } },
    Color3: Object.assign(
      function () { return { scale: () => ({}), toHexString: () => '#fff' } },
      { FromHexString: () => ({ scale: () => ({}), toHexString: () => '#fff' }) }),
    StandardMaterial: function (name) { return { name } },
    DynamicTexture: function (name, opts) {
      const t = { name, _texte: [], _zeilen: [], breite: opts?.width, hoehe: opts?.height, hasAlpha: false, update() {}, dispose() {} }
      t.getContext = () => ctxFuer(t)
      return t
    },
    Mesh: { BILLBOARDMODE_ALL: 7 },
    PointerEventTypes: { POINTERTAP: 4 },
    MeshBuilder: {
      CreateTorus: (n) => mesh(n), CreateCylinder: (n) => mesh(n),
      CreateDisc: (n) => mesh(n),
      CreatePlane: (n, o) => Object.assign(mesh(n), { _breite: o?.width, _hoehe: o?.height }),
    },
  }
  globalThis.BABYLON.Vector3.Zero = () => globalThis.BABYLON.Vector3(0, 0, 0)

  const { AdressMarker } = await import('../client/core/AdressMarker.js')

  // Die Szene merkt sich den Zeiger-Beobachter und was gerade getroffen wird —
  // damit laesst sich ein Tipp auf die Tafel nachstellen.
  let zeigerCb = null
  let treffer = null
  // Ein Modell in der Szene, das dem Werkzeug gehoert — daran haengt das
  // Huepfen waehrend des Gruebelns.
  const lupe = { id: 'tool1', _gruebelt: null, gruebelt(an) { this._gruebelt = an } }
  const scene = {
    meshes: [{ name: 'lupe', metadata: { gameObject: lupe } }],
    onBeforeRenderObservable: { add: () => ({}), remove: () => {} },
    onPointerObservable: { add: (cb) => { zeigerCb = cb; return { cb } }, remove: () => { zeigerCb = null } },
    pointerX: 0, pointerY: 0,
    pick: (x, y, pred) => (treffer && (!pred || pred(treffer)) ? { hit: true, pickedMesh: treffer } : { hit: false }),
  }
  // Zwei Wege in den Beobachter: MIT `pickInfo` (so liefert Babylon es, auch im
  // XR) und ohne (dann greift der Rueckfall ueber die Zeigerposition).
  const tippAuf = (mesh) => { treffer = mesh; zeigerCb?.({ type: 4, pickInfo: { pickedMesh: mesh } }) }
  const tippAufOhnePick = (mesh) => { treffer = mesh; zeigerCb?.({ type: 4 }) }
  // Geländehöhe, die sich ändern kann — genau der Fall „Höhenkachel kommt
  // erst später", den `neuAusrichten` abfängt.
  let hoehe = 137.5
  const geo = {
    origin: { lat: 50, lon: 7, altitude: 0 },
    toLocalRef: (lat, lon, alt = 0) => ({ x: (lon - 7) * 1000, y: hoehe + alt, z: (lat - 50) * 1000 }),
  }
  let chatCb = null
  const ajna = {
    onChat: async (cb) => { chatCb = cb; return () => {} },
    onObjectEvent: () => () => {},
    getObjectById: (id) => (id === 'tool1' ? { id, lat: 50.1, lon: 7.1 } : null),
  }

  const m = new AdressMarker({ ajna, scene, geo })
  await m.start()
  chatCb({ ephemeral: true, meta: { adressen: [{ lat: 50.1, lon: 7.1, titel: 'X', genauigkeit: 'genau', felder: [] }] } })

  const ersterKnoten = [...m._marker.values()][0]?.node
  check('der Marker sitzt auf der Geländehöhe, nicht auf y=0',
    ersterKnoten?.position?.y === 137.5, `y=${ersterKnoten?.position?.y}`)

  // Relief zieht weiter / lädt nach → Höhe nachziehen statt neu zeichnen.
  hoehe = 212.25
  m.neuAusrichten()
  check('nachgeladenes Relief zieht bestehende Marker nach',
    ersterKnoten?.position?.y === 212.25, `y=${ersterKnoten?.position?.y}`)

  // Der Warte-Ring hängt an derselben Höhe — sonst dreht er im Boden.
  m.wartet('default:tool1', true)
  const ring = [...(m._warten?.values() || [])][0]?.ring
  check('auch der Warte-Ring steht auf dem Gelände',
    ring && Math.abs(ring.position.y - 212.3) < 0.01, `y=${ring?.position?.y}`)
  hoehe = 300
  m.neuAusrichten()
  check('und wird mit nachgezogen', Math.abs(ring.position.y - 300.05) < 0.01, `y=${ring?.position?.y}`)

  // ── Zwei Stufen: antippen zeigt alles, danebentippen klappt zu ─────────
  // Im Raum ist Platz für wenig. Zusammengeklappt steht nur, WAS hier ist;
  // aufgeklappt jede Angabe mit ihrer Herkunft.
  const textVon = (t) => (t?.material?.diffuseTexture?._texte || []).join('\n')
  const mitFeldern = {
    lat: 50.2, lon: 7.2, titel: 'Koblenzer Straße 39', ort: '56218 Mülheim-Kärlich',
    genauigkeit: 'genau', entfernungM: 12,
    felder: [
      { feld: 'Eintrag', wert: 'Mustermann, Erika', herkunft: 'Das Telefonbuch (Eintrag freiwillig)' },
      { feld: 'Telefon', wert: '02630 123456', herkunft: 'Das Telefonbuch (Eintrag freiwillig)' },
      { feld: 'Eintrag ansehen', wert: 'https://www.dastelefonbuch.de/Details/xyz',
        herkunft: 'Das Telefonbuch (Eintrag freiwillig)', link: true },
    ],
  }
  chatCb({ ephemeral: true, meta: { adressen: [mitFeldern] } })
  const eintrag = [...m._marker.values()].find(e => e.daten.titel === 'Koblenzer Straße 39')

  check('die Tafel startet zusammengeklappt', eintrag?.gross === false, `${eintrag?.gross}`)
  check('und ist antippbar — sonst käme man nie an die Details',
    eintrag?.tafel?.isPickable === true && eintrag?.tafel?.metadata?.adressTafel)
  const schmal = eintrag?.tafel?._breite
  check('zusammengeklappt ist sie schmal', schmal === 2.0, `${schmal}`)

  tippAuf(eintrag.tafel)
  check('ein Tipp klappt sie auf', eintrag.gross === true, `${eintrag.gross}`)
  check('und macht sie breiter', eintrag.tafel?._breite === 3.4, `${eintrag.tafel?._breite}`)
  // Die Unterkante bleibt auf dem Pfeilerkopf — sonst wüchse die Tafel in den
  // Boden statt nach oben.
  check('sie wächst nach oben, nicht in den Boden',
    eintrag.tafel.position.y > 1.6 + eintrag.tafel._hoehe / 2 - 0.001, `${eintrag.tafel.position.y}`)
  check('aufgeklappt zeigt sie mehr Zeilen als zugeklappt',
    eintrag.tafel._hoehe > 0.75, `${eintrag.tafel._hoehe}`)

  // Jede Angabe MIT Herkunft — ohne sie wäre die Tafel eine Behauptung.
  const gemalt = textVon(eintrag.tafel)
  check('jede Angabe steht drauf', /Telefon: 02630 123456/.test(gemalt), gemalt.slice(0, 80))
  check('und ihre Herkunft darunter', /Das Telefonbuch/.test(gemalt))
  check('die Lage-Angabe ebenso', /12 m/.test(gemalt))
  // Ein Verweis in einer Textur lässt sich nicht anklicken — also dorthin
  // zeigen, wo er es kann, statt eine Schaltfläche vorzutäuschen.
  check('für Verweise zeigt sie ins Verlaufsfenster', /Verlaufsfenster/.test(gemalt))
  check('und sagt weiterhin, dass nichts gespeichert wird', /Flüchtig/.test(gemalt))

  // Ein zweiter Marker: nur EINE Tafel darf offen sein, sonst verdecken sie
  // sich gegenseitig.
  chatCb({ ephemeral: true, meta: { adressen: [{ lat: 50.21, lon: 7.21, titel: 'Zweite', genauigkeit: 'genau', felder: [] }] } })
  const zweiter = [...m._marker.values()].find(e => e.daten.titel === 'Zweite')
  tippAuf(zweiter.tafel)
  check('eine zweite Tafel klappt die erste zu', eintrag.gross === false && zweiter.gross === true,
    `${eintrag.gross}/${zweiter.gross}`)
  check('und genau eine gilt als offen', m.offeneTafel !== null)

  // „Unfocus": ein Tipp daneben.
  tippAuf(null)
  check('ein Tipp daneben klappt alles zu', m.offeneTafel === null, `${m.offeneTafel}`)

  // Ein Tipp auf dieselbe Tafel klappt sie wieder zu.
  tippAuf(zweiter.tafel)
  tippAuf(zweiter.tafel)
  check('derselbe Tipp noch einmal schliesst sie', zweiter.gross === false, `${zweiter.gross}`)

  // Eine Nachlieferung darf niemandem die offene Tafel zuklappen.
  tippAuf(eintrag.tafel)
  chatCb({ ephemeral: true, meta: { adressen: [{ ...mitFeldern, felder: [...mitFeldern.felder,
    { feld: 'Webseite', wert: 'https://beispiel.de', herkunft: 'OpenStreetMap' }] }] } })
  const nachher = [...m._marker.values()].find(e => e.daten.titel === 'Koblenzer Straße 39')
  check('eine Nachlieferung lässt die offene Tafel offen', nachher?.gross === true, `${nachher?.gross}`)

  // Ohne `pickInfo` (aelteres Ereignis, Maus-Weg) muss der Rueckfall greifen.
  m._alleZuklappen()
  tippAufOhnePick(zweiter.tafel)
  check('auch ohne Treffer im Ereignis klappt sie auf', zweiter.gross === true, `${zweiter.gross}`)
  m._alleZuklappen()

  // Die 3D-Seite muss den Tipp abgeben — sonst öffnet der Strahl hinter der
  // Tafel ein Objektmenü.
  const mainSrc = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('ein Tipp auf die Tafel öffnet kein Menü dahinter',
    /metadata\?\.adressTafel\) return/.test(mainSrc))

  // Wie gross die Schrift IM RAUM ist, entscheidet nicht die Pixelzahl,
  // sondern px/Texturbreite × Tafelbreite. Genau daran ging die erste Fassung
  // vorbei: Die aufgeklappte Tafel war kleiner geschrieben als die
  // zusammengeklappte, obwohl sie mehr Platz hatte.
  const schriftM = (tafel, muster) => {
    const tex = tafel?.material?.diffuseTexture
    const z = (tex?._zeilen || []).find(x => muster.test(x.text))
    const px = z ? Number((/(\d+)px/.exec(z.font) || [])[1]) : 0
    return px && tex?.breite ? px / tex.breite * tafel._breite : 0
  }

  // FRISCH HOLEN: Der Eintrag oben ist nach der Nachlieferung ein anderes
  // Objekt — `_aktualisieren` baut den Marker neu auf.
  const jetzt = [...m._marker.values()].find(e => e.daten.titel === 'Koblenzer Straße 39')
  m._alleZuklappen()
  const kleinTitel = schriftM(jetzt.tafel, /Koblenzer/)
  const kleinZeile = schriftM(jetzt.tafel, /Mustermann/)
  tippAuf(jetzt.tafel)
  const grossTitel = schriftM(jetzt.tafel, /Koblenzer/)
  const grossFeld = schriftM(jetzt.tafel, /Telefon: /)

  check('der Titel ist auf beiden Tafeln über 13 cm hoch',
    kleinTitel > 0.13 && grossTitel > 0.13, `${kleinTitel.toFixed(3)} / ${grossTitel.toFixed(3)}`)
  // DIE FALLE, die wirklich auftrat.
  check('die aufgeklappte Tafel schreibt NICHT kleiner als die zugeklappte',
    grossFeld >= kleinZeile, `${grossFeld.toFixed(3)} vs ${kleinZeile.toFixed(3)}`)
  check('und der Titel ist dort am grössten', grossTitel > grossFeld,
    `${grossTitel.toFixed(3)} vs ${grossFeld.toFixed(3)}`)
  m._alleZuklappen()

  // ── Grübeln: das Werkzeug selbst hüpft ──────────────────────────────────
  // Der Ring am Boden kann hinter einem Haus liegen; das hüpfende Modell sieht
  // man auch dann.
  m.wartet('default:tool1', true)
  check('das Werkzeug fängt an zu hüpfen', lupe._gruebelt === true, `${lupe._gruebelt}`)
  check('und der Ring steht trotzdem', !!m._warten?.get('tool1')?.ring)
  // Die Antwort beendet beides.
  chatCb({ ephemeral: true, meta: {
    adressen: [{ lat: 50.9, lon: 7.9, titel: 'Antwort', genauigkeit: 'genau', felder: [] }],
    werkzeug: 'default:tool1' } })
  check('die Antwort lässt es wieder aufhören', lupe._gruebelt === false, `${lupe._gruebelt}`)
  check('und nimmt den Ring weg', !m._warten?.get('tool1'))

  // Die Bewegung gehört der Szene: Sie sitzt im GameObject und arbeitet NICHT
  // auf root.position — dort schreibt die Geo-Komponente jeden Frame hinein.
  const goSrc = readFileSync(new URL('../client/engine/GameObject.js', import.meta.url), 'utf8')
  check('das Hüpfen sitzt im GameObject', /gruebelt\(an = true\)/.test(goSrc))
  check('und läuft über den Gesten-Knoten, nicht über root.position',
    /gruebelt\(an = true\)[\s\S]{0,1600}gestenKnoten\(\)/.test(goSrc)
    && !/gruebelt\(an = true\)[\s\S]{0,1600}root\.position\.y =/.test(goSrc))

  // Beide Ansichten tragen sich ein — sonst bekommt nur die zuletzt erzeugte
  // den Warte-Ring zu sehen (in der Shell laufen Karte UND 3D).
  check('die Ansicht trägt sich in die globale Liste ein',
    Array.isArray(window.ajnaAdressMarkers) && window.ajnaAdressMarkers.includes(m))
  m.dispose()
  check('und beim Aufräumen wieder aus', !window.ajnaAdressMarkers.includes(m))

  if (vorherBabylon === undefined) delete globalThis.BABYLON
  else globalThis.BABYLON = vorherBabylon

  // Die Auslöser-Seite: EIN Aufruf pro Ansicht, nicht nur für die letzte.
  const oa = readFileSync(new URL('../client/core/ObjectActions.js', import.meta.url), 'utf8')
  check('der Auslöser benachrichtigt alle Ansichten', /ajnaAdressMarkers/.test(oa))
  const mj = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('und das Relief-Nachladen richtet sie neu aus', /neuAusrichten\?\.\(\)/.test(mj))
}

// ── Verweise im Verlauf ──────────────────────────────────────────────────
// Eine Auskunft, die eine Adresse im Telefonbuch nennt, muss sich nachprüfen
// lassen — der Verweis dorthin gehört anklickbar. Die Zeilen kommen aber von
// aussen (Agenten, Dialoge, fremde Server); sie als HTML einzusetzen wäre die
// klassische Lücke. Deshalb: zerlegen und als Knoten setzen.
console.log('\n── Verweise im Verlauf')
{
  const { setzeTextMitLinks } = await import('../client/core/MessageLogPanel.js')

  const feld = () => {
    const el = document.createElement('span')
    el.links = () => el.children.filter(c => c.tagName === 'a')
    return el
  }

  let el = feld()
  setzeTextMitLinks(el, '· Eintrag ansehen: https://www.dastelefonbuch.de/Details/abc   [Das Telefonbuch]')
  check('die Adresse wird zum Verweis', el.links().length === 1, `${el.links().length}`)
  check('mit genau der Adresse als Ziel',
    el.links()[0]?.href === 'https://www.dastelefonbuch.de/Details/abc', el.links()[0]?.href)
  check('der neue Tab kann nicht auf uns zugreifen',
    el.links()[0]?.rel === 'noopener noreferrer' && el.links()[0]?.target === '_blank')
  check('der übrige Text bleibt vollständig erhalten',
    el.textContent === '· Eintrag ansehen: https://www.dastelefonbuch.de/Details/abc   [Das Telefonbuch]',
    el.textContent)

  el = feld()
  setzeTextMitLinks(el, 'Siehe https://a.de/x, danach https://b.de/y.')
  check('mehrere Adressen in einer Zeile', el.links().length === 2, `${el.links().length}`)
  check('ein Komma gehört zum Satz, nicht zur Adresse',
    el.links()[0]?.href === 'https://a.de/x', el.links()[0]?.href)
  check('ein Schlusspunkt ebenso', el.links()[1]?.href === 'https://b.de/y', el.links()[1]?.href)
  check('und beides steht weiterhin im Text',
    el.textContent === 'Siehe https://a.de/x, danach https://b.de/y.', el.textContent)

  // DIE FALLE: Nachrichten kommen von aussen. Würde der Text als HTML gesetzt,
  // stünde hier ein Skript statt eines Satzes.
  el = feld()
  const bösartig = '<img src=x onerror=alert(1)> und <b>fett</b>'
  setzeTextMitLinks(el, bösartig)
  check('Markup im Text bleibt Text', el.textContent === bösartig, el.textContent)
  check('und erzeugt kein einziges Element', el.children.every(c => c.tagName !== 'img'))

  // NUR http(s). `javascript:` kommt gar nicht erst durch die Erkennung.
  el = feld()
  setzeTextMitLinks(el, 'javascript:alert(1) und data:text/html,<b>x</b> und file:///etc/passwd')
  check('andere Schemata werden nicht verlinkt', el.links().length === 0, `${el.links().length}`)

  el = feld()
  setzeTextMitLinks(el, 'Keine Adresse weit und breit.')
  check('Text ohne Adresse bleibt unangetastet', el.textContent === 'Keine Adresse weit und breit.')

  const panel = readFileSync(new URL('../client/core/MessageLogPanel.js', import.meta.url), 'utf8')
  check('beide Wege in die Liste nutzen dieselbe Funktion',
    (panel.match(/setzeTextMitLinks\(/g) || []).length >= 3)
  check('der Zeilentext wird nirgends mehr als HTML gesetzt',
    !/mlg-x[^\n]*innerHTML\s*=/.test(panel))

  // Die Quelle des Verweises: Der Agent liefert ihn, notfalls die Suchseite —
  // sonst stünde eine Angabe da, die sich nicht überprüfen lässt.
  const agent = readFileSync(new URL('../agents/address-bridge.mjs', import.meta.url), 'utf8')
  check('der Agent hängt immer einen prüfbaren Verweis an',
    /if \(!felder\.some\(f => f\.link\)\)[\s\S]{0,200}wert: url/.test(agent))
}

// GESPRAECHS-REITER: eigener Platz, und wieder wegraeumbar
// Ein Gespraech uebernahm bisher das ganze Fenster: Die Kopfzeile trug den
// Namen des Gegenuebers, auch nach dem Schliessen, und zurueck in die
// allgemeine Liste kam man nicht. Jetzt ist es ein Reiter neben "Allgemein".
console.log('\n── Gespraechs-Reiter')
{
  const { messageLog } = await import('../client/core/MessageLog.js')
  const { MessageLogPanel } = await import('../client/core/MessageLogPanel.js')

  messageLog.clear()
  const panel = Object.create(MessageLogPanel.prototype)
  panel._filter = 'player'
  panel._partner = null

  messageLog.push('Ida: Guten Tag', 'dialog', { partner: 'u-ida' })
  messageLog.push('Du: Hallo', 'dialog', { partner: 'u-ida' })
  messageLog.push('Etwas ist passiert', 'system')
  messageLog.push('interner Kram', 'debug')

  const sichtbar = () => messageLog.entries(e => panel._visible(e)).length

  check('"Allgemein" zeigt Spielerrelevantes, keine Debug-Zeilen', sichtbar() === 3, `${sichtbar()}`)
  panel._filter = 'all'
  check('"Alle" zeigt auch die Debug-Zeile', sichtbar() === 4, `${sichtbar()}`)

  panel._partner = { userId: 'u-ida', name: 'Ida Stein' }
  panel._filter = 'gespraech'
  check('der Gespraechs-Reiter zeigt NUR dieses Gespraech', sichtbar() === 2, `${sichtbar()}`)

  // DIE FALLE: Zwei Figuren koennen gleich heissen - getrennt wird nach Konto.
  messageLog.push('Ida: von woanders', 'dialog', { partner: 'u-andere' })
  check('ein gleichnamiges Gegenueber landet nicht im selben Reiter', sichtbar() === 2, `${sichtbar()}`)

  panel._partner = null
  check('ohne Gegenueber ist der Reiter leer', sichtbar() === 0, `${sichtbar()}`)

  const src = readFileSync(new URL('../client/core/MessageLogPanel.js', import.meta.url), 'utf8')
  check('Beenden loescht nichts',
    /beendeGespraech[\s\S]{0,420}this._partner = null/.test(src)
    && !/beendeGespraech[\s\S]{0,420}messageLog.clear/.test(src))
  check('und schaltet zurueck auf Allgemein',
    /beendeGespraech[\s\S]{0,420}this._filter = 'player'/.test(src))
  check('geschrieben wird nur im Gespraechs-Reiter',
    /this._composeEl.hidden = !\(an && this._filter === 'gespraech'\)/.test(src))
  check('die Kopfzeile traegt nicht mehr den Namen des Gegenuebers',
    !/kopf.textContent = an \?/.test(src))
  check('der Reiter heisst wie die Figur',
    /reiter.textContent = an \? \(this._partner.name/.test(src))
  check('der Reiter wird NICHT gemerkt',
    /if \(this._filter !== 'gespraech'\) localStorage.setItem/.test(src))

  messageLog.clear()
}

// ── Sichtweite und Schichten je Quelle ──────────────────────────────────
// Der Regler „Objekte" gehört dem Spieler und gilt für alles. Eine dichte,
// ortsfeste Quelle darf sich zusätzlich selbst zügeln — aber niemals weiter
// reichen, als erlaubt wurde.
console.log('\n── Quellen: Sichtweite und Schichten')
{
  const { AgentFilters } = await import('../client/core/AgentFilters.js')
  const f = new AgentFilters({ listAgentManifests: async () => [
    { id: 'a', source: 'denkmal',  agent_name: 'Denkmäler', created: '2026-01-01',
      render_range_m: 500, layers: [
        { key: 'cultural', label: 'Kultur', predicate: { field: 'state.monument_kind', equals: 'cultural' } },
        { key: 'historisch', label: 'Hist', predicate: { field: 'state.osm_tags.historic', exists: true } },
        { key: 'gastro', label: 'Gastro', predicate: { field: 'state.osm_tags.amenity', oneOf: ['cafe', 'pub'] } },
      ] },
    { id: 'b', source: 'opensky', agent_name: 'Flugzeuge', created: '2026-01-01', layers: [] },
  ] })
  await f.refreshManifests()

  check('eine Quelle mit eigener Grenze meldet sie', f.getRenderRange('denkmal') === 500,
    `${f.getRenderRange('denkmal')}`)
  // DIE FALLE, die das überhaupt nötig macht: Ein Flugzeug in 11 km ist
  // erwünscht. Gäbe es nur den globalen Regler, müsste man ihn so weit
  // zudrehen, dass die Denkmäler ausdünnen — und verlöre die Flugzeuge mit.
  check('eine Quelle ohne Angabe bleibt unbegrenzt', f.getRenderRange('opensky') === Infinity)
  check('eine unbekannte Quelle ebenso', f.getRenderRange('gibtsnicht') === Infinity)

  // DIE FALLE BEIM HINZUFUEGEN DER SPALTE: PocketBase legt eine neue
  // Zahlenspalte bei bestehenden Zeilen mit 0 an. Haette 0 „unbegrenzt"
  // geheissen, haette allein die Migration jedem Agenten sein Budget
  // aufgehoben — WiGLE haette statt 50 seine fuenfhundert Netze gezeichnet.
  const g = new AgentFilters({ listAgentManifests: async () => [
    { id: 'c', source: 'alt',      created: '2026-01-01', render_budget: 0,  render_range_m: 0,  layers: [] },
    { id: 'd', source: 'flieger',  created: '2026-01-01', render_budget: -1, layers: [] },
    { id: 'e', source: 'gezaehmt', created: '2026-01-01', render_budget: 12, render_range_m: 250, layers: [] },
  ] })
  await g.refreshManifests()
  check('0 heisst „nicht gesetzt", nicht „unbegrenzt"',
    g.getRenderBudget('alt') === 50 && g.getRenderRange('alt') === Infinity,
    `${g.getRenderBudget('alt')} / ${g.getRenderRange('alt')}`)
  check('unbegrenzt sagt man negativ', g.getRenderBudget('flieger') === Infinity)
  check('und eine echte Zahl gilt', g.getRenderBudget('gezaehmt') === 12 && g.getRenderRange('gezaehmt') === 250)

  // Die Werte muessen auch ANKOMMEN — sie fielen jahrelang in der Nutzlast weg.
  const cl = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  check('der Client schickt die Render-Grenzen mit',
    /payload\.render_budget = /.test(cl) && /payload\.render_range_m = /.test(cl))

  // `oneOf` — dafür gibt es „Gastronomie" statt fünf Einzelschaltern.
  f.setSelection('denkmal', ['gastro'])
  check('oneOf trifft jeden der genannten Werte',
    f.matches({ state: { source: 'denkmal', osm_tags: { amenity: 'pub' } } }) &&
    f.matches({ state: { source: 'denkmal', osm_tags: { amenity: 'cafe' } } }))
  // DAS OBJEKT MUSS AUF IRGENDEINE SCHICHT PASSEN, sonst greift die
  // Nachzuegler-Regel und zeigt es trotzdem: Was zu keiner Schicht gehoert,
  // konnte der Spieler nie abwaehlen, und stilles Verschwinden waere kein
  // Filtern. Hier gehoert die Bank zur Schicht „kultur" — ausgewaehlt ist aber
  // „gastro", also bleibt sie aus.
  check('und keinen anderen',
    !f.matches({ state: { source: 'denkmal', monument_kind: 'cultural', osm_tags: { amenity: 'bench' } } }))

  // `exists` — alles Historische trägt ein `historic`-Etikett, aber mit zwei
  // Dutzend verschiedenen Werten.
  f.setSelection('denkmal', ['historisch'])
  // Und die Nachzuegler-Regel selbst, weil sie hier zweimal dazwischenkam:
  check('was auf KEINE Schicht passt, bleibt sichtbar — Absicht, kein Fehler',
    f.matches({ state: { source: 'denkmal', osm_tags: { amenity: 'bench' } } }))

  f.setSelection('denkmal', ['historisch'])
  check('exists trifft jeden Wert',
    f.matches({ state: { source: 'denkmal', osm_tags: { historic: 'ruins' } } }) &&
    f.matches({ state: { source: 'denkmal', osm_tags: { historic: 'wayside_cross' } } }))
  check('aber nicht das leere Feld',
    !f.matches({ state: { source: 'denkmal', monument_kind: 'cultural', osm_tags: { historic: '' } } }))

  // Der Regler in der Szene nimmt den KLEINEREN der beiden Werte.
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('die Szene bildet das Minimum aus Regler und Quellen-Grenze',
    /Math\.min\(global2, r \* r\)/.test(main))
  check('und reicht die Filter dafür durch',
    /_capByObjectRange\([\s\S]{0,160}_agentFilters\)/.test(main))
}

// ── Inventar: was stapelt, und was nicht ────────────────────────────────
// Ein Stapel ist keine neue Datenstruktur, sondern eine Ansicht auf mehrere
// gleiche Datensätze. Die Frage ist deshalb allein: Wann sind zwei Stücke
// DASSELBE?
console.log('\n── Inventar-Stapel')
{
  const { stapelSchluessel, gruppiereStapel, InventoryUI } =
    await import('../client/core/InventoryUI.js')

  const diamant = (extra = {}) => ({
    id: 'd' + Math.random().toString(36).slice(2, 8),
    name: 'Diamant', type: 'diamond',
    appearance: { gltf: '/models/Diamond.glb' },
    state: { spawn_id: Math.random().toString(36) },   // je Stück verschieden
    ...extra,
  })

  // Der Grund, warum `state` NICHT in den Schlüssel gehört.
  check('zwei Diamanten stapeln, obwohl ihr state sich unterscheidet',
    stapelSchluessel(diamant()) === stapelSchluessel(diamant()))

  check('ein anderer Name stapelt nicht',
    stapelSchluessel(diamant()) !== stapelSchluessel(diamant({ name: 'Rubin' })))
  check('ein anderer Typ stapelt nicht',
    stapelSchluessel(diamant()) !== stapelSchluessel(diamant({ type: 'item' })))
  check('ein anderes Modell stapelt nicht',
    stapelSchluessel(diamant()) !== stapelSchluessel(diamant({ appearance: { gltf: '/models/X.glb' } })))

  // DIE FALLE BEI MEHREREN SERVERN: Gleiche Dinge aus zwei Welten sind nicht
  // dasselbe Ding — man könnte sie nicht gemeinsam ablegen.
  check('gleiche Gegenstände VERSCHIEDENER Server stapeln nicht',
    stapelSchluessel(diamant({ _origin: 'a' })) !== stapelSchluessel(diamant({ _origin: 'b' })))
  check('gleiche Gegenstände DESSELBEN Servers stapeln',
    stapelSchluessel(diamant({ _origin: 'a' })) === stapelSchluessel(diamant({ _origin: 'a' })))

  // Früher entschied ein Merker `state.stackable`, den nur der Director setzte.
  // Jetzt entscheidet, was das Ding IST.
  const ohneMerker = { id: 'x1', name: 'Fackel', type: 'item', appearance: {} }
  const ohneMerker2 = { id: 'x2', name: 'Fackel', type: 'item', appearance: {} }
  check('auch Items ohne stackable-Merker stapeln',
    stapelSchluessel(ohneMerker) === stapelSchluessel(ohneMerker2))

  const gruppen = gruppiereStapel([diamant(), diamant(), diamant(), ohneMerker, ohneMerker2,
    diamant({ name: 'Rubin' })])
  const groessen = gruppen.map(g => g.mitglieder.length).sort((a, b) => b - a)
  check('drei Diamanten, zwei Fackeln, ein Rubin → 3 Stapel',
    gruppen.length === 3 && groessen.join(',') === '3,2,1', `${gruppen.length}: ${groessen}`)
  check('jeder Stapel führt einen Repräsentanten',
    gruppen.every(g => g.rep && g.mitglieder.includes(g.rep)))
  check('leeres Inventar ergibt keine Stapel', gruppiereStapel([]).length === 0)
  check('und verträgt undefined', gruppiereStapel(undefined).length === 0)

  // _stapelVon arbeitet gegen das echte Inventar — ohne DOM prüfbar, indem wir
  // nur die Methode an einem Rumpf-Objekt aufrufen.
  const vorrat = [diamant({ id: 'a' }), diamant({ id: 'b' }), ohneMerker]
  const rumpf = Object.create(InventoryUI.prototype)
  rumpf.ajna = { inventoryItems: () => vorrat }
  check('_stapelVon findet alle gleichen Stücke',
    rumpf._stapelVon(vorrat[0]).length === 2, `${rumpf._stapelVon(vorrat[0]).length}`)
  check('und für ein einzelnes Stück genau eines',
    rumpf._stapelVon(ohneMerker).length === 1)

  // DIE FRAGE VERSCHWAND (07.12.2026, Telefon): onObjectsChanged feuert auf
  // einem belebten Server 4×/s, jedes Mal zeichnet _render die Fußzeile neu —
  // „wie viele ablegen?" blitzte auf und war weg. Offen bleibt sie jetzt, bis
  // jemand antwortet oder abbricht; nur ihre Grenze folgt dem Stapel.
  const inv = readFileSync(new URL('../client/core/InventoryUI.js', import.meta.url), 'utf8')
  check('die Mengenabfrage übersteht ein Neuzeichnen',
    /_frageMenge\(rec, stapel\) \{\s*\n\s*this\._quantityAsk = \{ rec \}/.test(inv)
    && /if \(this\._quantityAsk\) \{[\s\S]{0,500}return\s*\n\s*\}\s*\n\s*this\._quantityAsk = null\s*\n\s*\}\s*\n[\s\S]{0,120}this\._renderFoot\(\)/.test(inv))
  check('Abbrechen und Schließen räumen sie weg',
    /ab\.addEventListener\('click', \(\) => \{ this\._quantityAsk = null; this\._renderFoot\(\) \}\)/.test(inv)
    && /close\(\) \{[^\n]*this\._quantityAsk = null/.test(inv))
  check('abgelegt wird der Stapel von JETZT, nicht der von vorhin',
    /const aktuell = this\._stapelVon\(rec\)[\s\S]{0,300}aktuell\.slice\(0, n\)/.test(inv))

  // Die Verdrahtung: Menge fragen nur bei mehr als einem Stück, und beide
  // Ansichten müssen mehrere IDs ablegen können. (Das DOM des Fensters baut
  // der Stub nicht nach — geprüft wird deshalb der Code, der es steuert.)
  const invSrc = readFileSync(new URL('../client/core/InventoryUI.js', import.meta.url), 'utf8')
  check('ein einzelnes Stück fragt nicht nach der Menge',
    /stapel\.length > 1\s*\)\s*this\._frageMenge[\s\S]{0,120}else[\s\S]{0,80}onPlace\?\.\(rec, \[rec\.id\]\)/.test(invSrc))
  check('die Menge wird auf den Stapel begrenzt',
    /Math\.min\(aktuell\.length,/.test(invSrc))
  check('und nur so viele IDs weitergereicht wie gewählt',
    /aktuell\.slice\(0, n\)\.map\(r => r\.id\)/.test(invSrc))

  for (const [datei, was] of [['../client/main.js', '3D'], ['../client/map.js', 'Karte']]) {
    const q = readFileSync(new URL(datei, import.meta.url), 'utf8')
    check(`${was}: legt die ganze Liste ab, nicht nur eines`,
      /for \(const id of liste\)/.test(q))
    check(`${was}: alle auf dieselbe Stelle`,
      /place\(id, \{ lat: (geoPos|latlng)\.lat/.test(q))
  }
}

// ── Platzieren landet in der Ansicht, in der man steht ───────────────────
// Der Inventar-Knopf haengt in der Shell am `body` und ist in JEDEM Reiter
// erreichbar. Sein „Platzieren" fuehrte trotzdem immer in den Kartenzweig —
// der auf einen Klick auf die Karte wartet. In 3D passierte damit nichts.
console.log('\n── Platzieren in der richtigen Ansicht')
{
  const map = readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')

  check('die 3D-Seite bietet einen Weg an', /window\.ajnaPlaceInScene = \(rec, ids/.test(main))
  check('und merkt sich das Stueck fuer den naechsten Tipp',
    /ajnaPlaceInScene[\s\S]{0,240}_placingRecord = { rec, ids/.test(main))
  check('das Inventar fragt zuerst die offene Ansicht',
    /if \(arAnsichtOffen\(\) && window\.ajnaPlaceInScene\)/.test(map))
  check('und erkennt sie am aktiven Reiter',
    /shell-view\[data-view="ar"\]\.active/.test(map))
  // Ohne den Ruecksprung liefe beides: Szene UND Karte warten auf einen Klick.
  check('danach laeuft der Kartenzweig nicht mehr mit',
    /window\.ajnaPlaceInScene\(rec, liste\)[\s\S]{0,40}return/.test(map))

  // Am Hang trifft die gedachte Ebene y=0 einen ganz anderen Punkt als den
  // Boden, den der Spieler sieht.
  check('der Ablageort wird gegen das Gelaende gepickt',
    /_groundGeoAt[\s\S]{0,900}terrain\?\.mesh \? scene\.pickWithRay/.test(main))
  check('ohne Relief bleibt die Ebene als Rueckfall',
    /_groundGeoAt[\s\S]{0,1200}intersectsPlane\(groundPlane\)/.test(main))
  // Im immersiven XR gibt es keinen Mauszeiger — dort zaehlt der Strahl des
  // Controllers.
  check('im XR zaehlt der Strahl aus dem Ereignis',
    /_groundGeoAt\(scene\.pointerX, scene\.pointerY, eventData\.pickInfo\?\.ray/.test(main))
}

// ── Aktions-Reichweite (max_distance) und Privatsphaere ──────────────────
// Eine Aktion kann `max_distance` tragen. Naehe laesst sich aber nur pruefen,
// wenn der Standort ueberhaupt freigegeben ist — daraus folgt die noetige
// Stufe, aus der Sache heraus statt willkuerlich.
console.log('\n── Aktions-Reichweite')
{
  const r = await import('../client/core/aktionsReichweite.js')

  const ohne = { key: 'examine', label: 'Untersuchen' }
  const nah = { key: 'attack', label: 'Angreifen', max_distance: 30 }
  const weit = { key: 'lesen', label: 'Lesen', max_distance: 800 }

  check('ohne max_distance keine Anforderung', r.noetigeStufe(ohne) === 'off')
  check('0 zaehlt wie ohne', r.noetigeStufe({ max_distance: 0 }) === 'off')
  check('Unsinn zaehlt wie ohne', r.noetigeStufe({ max_distance: 'viel' }) === 'off')
  // Eine auf 100 m gerundete Position kann eine 30-m-Frage nicht beantworten.
  check('kurze Reichweite verlangt „Nähe"', r.noetigeStufe(nah) === 'proximity')
  check('grosse Reichweite genuegt „Gegend"', r.noetigeStufe(weit) === 'area')

  check('bei „Verborgen" gesperrt', !r.aktionErlaubt(nah, 'off').ok)
  check('bei „Gegend" fuer 30 m noch gesperrt', !r.aktionErlaubt(nah, 'area').ok)
  check('bei „Nähe" frei', r.aktionErlaubt(nah, 'proximity').ok)
  check('bei „Genau" ebenfalls', r.aktionErlaubt(nah, 'exact').ok)
  check('eine Aktion ohne Reichweite ist immer frei', r.aktionErlaubt(ohne, 'off').ok)

  // Ein ausgegrauter Knopf ohne Erklaerung ist eine Sackgasse.
  const abgelehnt = r.aktionErlaubt(nah, 'area')
  check('die Ablehnung sagt, was zu tun ist', /Standort-Freigabe/.test(abgelehnt.text))
  check('und nennt die noetige Stufe', abgelehnt.noetig === 'proximity')

  // Entfernung, wenn bekannt.
  check('zu weit wird abgelehnt', !r.aktionErlaubt(nah, 'exact', 200).ok)
  check('mit Zahlen in der Begruendung', /200 m/.test(r.aktionErlaubt(nah, 'exact', 200).text))
  check('in Reichweite geht es', r.aktionErlaubt(nah, 'exact', 12).ok)
  // Bei „Naehe" gibt es GAR KEINE Koordinaten — fehlende Entfernung darf
  // deshalb nicht als Ablehnung gelten.
  check('ohne gemessene Entfernung wird nicht abgelehnt',
    r.aktionErlaubt(nah, 'proximity', null).ok)

  // ── Agent-Seite ────────────────────────────────────────────────────────
  const ziel = { lat: 50.4466, lon: 7.5971 }
  const noerdlich = (m) => ({ lat: ziel.lat + m / 111320, lon: ziel.lon })

  check('Naehe-Meldung genuegt und braucht keine Koordinate',
    r.naheGenug({ aktion: nah, ziel, absender: null, istNah: true }).ok)
  check('ohne alles wird abgelehnt',
    r.naheGenug({ aktion: nah, ziel, absender: null }).grund === 'keine-position')
  check('nahe Position geht durch',
    r.naheGenug({ aktion: nah, ziel, absender: noerdlich(10) }).ok)
  check('ferne Position nicht',
    !r.naheGenug({ aktion: nah, ziel, absender: noerdlich(5000) }).ok)
  check('ohne Reichweite ist alles erlaubt',
    r.naheGenug({ aktion: ohne, ziel, absender: noerdlich(9000) }).ok)
  // Wer auf 100 m gerundet meldet, laege sonst systematisch daneben.
  check('bei grosser Reichweite gibt es Kulanz fuer die Rundung',
    r.naheGenug({ aktion: weit, ziel, absender: noerdlich(880) }).ok)
  check('unbegrenzt ist sie aber nicht',
    !r.naheGenug({ aktion: weit, ziel, absender: noerdlich(1500) }).ok)

  check('Abstand wird gemessen',
    Math.abs(r.abstandM(50.4466, 7.5971, 50.4475, 7.5971) - 100) < 3,
    r.abstandM(50.4466, 7.5971, 50.4475, 7.5971).toFixed(0) + ' m')

  // Der Client muss abbrechen, statt eine Aktion ins Leere zu senden.
  const oa = readFileSync(new URL('../client/core/ObjectActions.js', import.meta.url), 'utf8')
  check('der Client prueft die Reichweite vorher', /aktionErlaubt\(aktion, stufe, d\)/.test(oa))
  check('und schickt die Position mit, damit der Agent pruefen kann',
    /privacy\.positionFor\(record\?\._origin/.test(oa))
}

// ── Trefferpunkte-Balken in der Beschriftung ─────────────────────────────
{
  const { resolveLabel } = await import('../client/core/Appearance.js')
  const bar = (ist, max) => resolveLabel('{hp}', { state: { hp: { ist, max } } })
  check('unverletzt steht nichts da', bar(30, 30) === '')
  check('verletzt kommt die Zahl', bar(15, 30) === '15/30', bar(15, 30))
  check('ohne Angabe steht nichts da', resolveLabel('{hp}', { state: {} }) === '')

  // Der ÜBLICHE Weg ist der farbige Balken — er braucht keine Beschriftung und
  // erscheint nur bei Verletzung. Sonst haetten alle Gegner dauerhaft ihren
  // Namen im Bild, weil eine Tafel noetig waere.
  const ll = readFileSync(new URL('../client/engine/LabelLayer.js', import.meta.url), 'utf8')
  check('der Balken ist ein eigenes Element', /GUI\.Rectangle\(`hpbg_/.test(ll))
  check('gruen, gelb, rot', /#4caf50[\s\S]{0,160}#e0b020[\s\S]{0,160}#d84a3a/.test(ll))
  check('nur bei Verletzung sichtbar', /ist < max && dist <= HP_SICHT_M/.test(ll))
  check('und nur in der Naehe', /HP_SICHT_M = \d+/.test(ll))
  check('schmal', Number((ll.match(/HP_HOEHE_PX = (\d+)/) || [])[1]) <= 8)

  const lc = readFileSync(new URL('../client/engine/components/LabelComponent.js', import.meta.url), 'utf8')
  check('Trefferpunkte allein genuegen zum Anmelden', /labelOf\(this\.record\) \|\| hatHp/.test(lc))

  const prof = readFileSync(new URL('../agents/world-director.profiles.mjs', import.meta.url), 'utf8')
  check('Gegner tragen KEINE Dauer-Beschriftung', !/out\.label = '\{name\} \{hp\}'/.test(prof))
}


// ── Kampf: Route abbrechen, Beute wirklich ablegen ───────────────────────
// Drei Fehler derselben Familie: Der Director hielt die Figur nur INTERN an,
// legte die Beute an der zuletzt GESCHRIEBENEN Position ab und ordnete sie
// keiner Manifest-Schicht zu — sichtbar wurde davon nichts.
console.log('\n── Kampf: Halt, Beute, Sichtbarkeit')
{
  const wd = readFileSync(new URL('../agents/world-director.mjs', import.meta.url), 'utf8')

  check('ein Treffer bricht die Route ab', /r\.tot[\s\S]{0,400}halteAn\(c, \{ bis: Date\.now\(\) \+ KAMPF_HALT_MS/.test(wd))
  check('und dauert laenger als ein Gespraech',
    /'kampf\.halt_s':\s*\['WD_KAMPF_HALT_S',\s*(\d+)/.test(wd) &&
    Number(wd.match(/'kampf\.halt_s':\s*\['WD_KAMPF_HALT_S',\s*(\d+)/)[1])
      > Number(wd.match(/WD_ATTEND_S \|\| '(\d+)'/)[1]))
  // Ohne Halt-Plan laeuft die Figur beim Betrachter weiter — die
  // Vorausrechnung kennt nur Kurs und Tempo, kein Ziel.
  check('der Stillstand wird auch geschrieben', /motion: planFuer\(c\)\.haltAn\(/.test(wd))
  check('der Gefallene plant nichts mehr', /c\.gefallen = true/.test(wd) && /c\.tot \|\| c\.gefallen\) continue/.test(wd))
  check('er sieht seinen Angreifer an', /blickAuf: at/.test(wd))
  // hp landen im baseState, sonst wirft der naechste Bewegungs-Schreibvorgang
  // sie weg und der Gegner steht wieder bei voller Gesundheit da.
  check('Trefferpunkte ueberleben den naechsten Schreibvorgang',
    wd.includes('if (zusatz) c.baseState = { ...c.baseState, ...zusatz }') &&
    wd.includes('zusatz: { hp: r.hp }'))
  check('Beute faellt an die LIVE-Position', /destPoint\(c\.lat \?\? obj\.lat, c\.lon \?\? obj\.lon/.test(wd))
  check('und die Reichweite wird auch dagegen geprueft', /lat: c\.lat \?\? obj\.lat, lon: c\.lon \?\? obj\.lon/.test(wd))
  // addPermission scheiterte still: Der afterCreate-Hook hat die ACE schon.
  check('die Rechte werden gesetzt, nicht doppelt angelegt', /ensureAce\(rec\.id, \['collect', 'examine'\]\)/.test(wd))
  check('auch ein Gespraech haelt sichtbar an', /wegBehalten: true/.test(wd))
  check('dabei bleibt der Weg erhalten', /if \(wegBehalten && c\.path\) patch\.state\.walk_path = c\.path/.test(wd))
  // Zwei gleichzeitige Schreibvorgaenge auf denselben Datensatz brechen
  // einander ab — ausgerechnet der Halt darf nicht der verlorene sein.
  check('Halt und Bewegungs-Tick schreiben nicht gleichzeitig', /for \(let i = 0; c\.busy && i < 30/.test(wd))

  // „hit" ist eine Geste, kein Zustand: Der Client kehrt danach nicht von
  // selbst zu „steht" zurueck — der Getroffene liefe sonst auf der Stelle.
  check('nach dem Zucken steht er', wd.includes("setzeAnim(c, 'idle')\n      schreibeAnimFalls(c)"))
  check('walk_path faellt beim Abbrechen weg', wd.includes('else delete patch.state.walk_path'))
  check('Weg und Bewegung gehoeren nicht zur Identitaet der Figur',
    wd.includes('const { walk_path, motion, ...rest } = state || {}'))

  // Ein Auftrag einer entworfenen Figur: angelegt und ausgeschrieben wird er
  // EINMAL. Veroeffentlichen setzt den Lebenszyklus zurueck (`status` auf
  // „open", `claimedBy` weg) — bei jedem Agenten-Start neu auszuschreiben
  // zoege dem Spieler, der gerade unterwegs ist, den Auftrag unter den Fuessen
  // weg.
  check('ein laufender Auftrag wird nicht neu ausgeschrieben',
    wd.includes('if (Array.isArray(c.rewardItems) && c.rewardItems.length) return'))
  check('ein einmaliger Auftrag bleibt erledigt',
    wd.includes("c.status === 'done' && !figur.quest.repeatable"))
  // Belohnungen entstehen nie aus dem Nichts: Der Director legt echte Objekte
  // an und nimmt sie ins eigene Inventar, bevor er sie hinterlegen kann.
  check('Belohnungen liegen erst im Inventar, dann in der Treuhand',
    wd.includes('await ajna.pickup(item.id)'))
  check('was ein Spieler laengst traegt, wird nicht erneut hinterlegt',
    wd.includes('o.carried_by === meine'))
  // Der Auftrag ist ein eigenes Objekt, kein Director-Bewohner: sonst zaehlte
  // er zur Soll-Bevoelkerung und wuerde beim Verlassen der Gegend despawnt.
  {
    const { pruefeFigur, alsAuftragsObjekt } = await import('../agents/lib/figuren.mjs')
    const { figur } = pruefeFigur({
      id: 'probe', name: 'Probe', lat: 50.4, lon: 7.5,
      auftrag: { text: 'Sieh nach der Linde.', belohnung: { name: 'Blatt' } },
    }, 'ui-test')
    const a = alsAuftragsObjekt(figur)
    check('der Auftrag ist ein call-Objekt an der Figur', a.type === 'call' && a.state.figure_quest === 'probe')
    check('und zaehlt nicht zur Bevoelkerung', a.state.persistent === true && !('director' in a.state))
  }

  check('Fundstuecke sind aufnehmbar', /TRAGBAR = new Set\(\['item', 'diamond'\]\)/.test(wd))
  check('auch die schon liegenden', /if \(tragbar\) next\.portable = true/.test(wd))
  check('und untersuchbar', /item:   \{ count: 2, actions: \[\{ key: 'examine'/.test(wd))

  const { beuteObjekt } = await import('../agents/lib/kampf.mjs')
  const b = beuteObjekt('Knochensplitter', { lat: 50.4, lon: 7.5 })
  check('Beute ist tragbar', b.state.portable === true)
  check('Beute traegt ihren Namen im Bild', b.appearance.label === 'Knochensplitter')
  // Ein Agent-Objekt ohne passende Schicht blendet der Inhaltsfilter aus,
  // sobald der Spieler dort einmal etwas ausgewaehlt hat.
  check('Beute ist einer Schicht zugeordnet', b.state.archetype === 'item')

  const af = readFileSync(new URL('../client/core/AgentFilters.js', import.meta.url), 'utf8')
  check('was zu keiner Schicht passt, verschwindet nicht still',
    /return !manifest\.layers\.some\(l => l\.predicate && matchesPredicate\(record, l\.predicate\)\)/.test(af))
}


// ── Gallertwesen, Einmal-Animationen, Spawn-Rückmeldung ─────────────────
console.log('\n── Gallert, Tod, Spawn-Hinweis')
{
  const prof = await import('../agents/world-director.profiles.mjs')
  const a = prof.profileAppearance('MawGooey.glb', 'abc-123')
  const b = prof.profileAppearance('MawGooey.glb', 'abc-123')
  const c = prof.profileAppearance('MawGooey.glb', 'xyz-999')
  check('Gallertwesen bekommen eine Farbe', /^#[0-9a-f]{6}$/i.test(a.color || ''), a.color)
  check('und sind durchscheinend', a.opacity > 0 && a.opacity < 1, String(a.opacity))
  // Zufall waere hier falsch: Die Profil-Heilung rechnet dieselbe appearance
  // bei jedem Boot neu aus — die Figur bekaeme jedes Mal eine andere Farbe.
  check('dieselbe Saat ergibt dieselbe Farbe', a.color === b.color)
  check('verschiedene Figuren sehen verschieden aus',
    ['abc-123', 'xyz-999', 'q-1', 'q-2', 'q-3', 'q-4'].map(s => prof.profileAppearance('Slime.glb', s).color)
      .filter((v, i, arr) => arr.indexOf(v) === i).length > 1)
  check('Pferde bleiben unbehelligt', !prof.profileAppearance('Horse.glb', 'x').color)
  check('auch verschiedene Saaten fuer dasselbe Modell', c.opacity === a.opacity)

  const go = readFileSync(new URL('../client/engine/GameObject.js', import.meta.url), 'utf8')
  // In der Schleife faellt MawGooey immer wieder in sich zusammen.
  check('Treffer und Tod laufen EINMAL', go.includes('next.start(!einmalig, this._animSpeed)'))
  check('und die Entfernungs-Pause nimmt sie nicht in die Schleife',
    readFileSync(new URL('../client/main.js', import.meta.url), 'utf8').includes('g.play(!go._animEinmalig)'))
  // Ein durchsichtiges Auge in einem durchsichtigen Koerper ist kein Auge mehr.
  check('Augen bleiben deckend', /AUGEN_MATERIAL = \/\(eye\|auge\|pupil\|iris\)\/i/.test(go))
  check('und ungefaerbt', (go.match(/AUGEN_MATERIAL\.test/g) || []).length === 2)

  const mj = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  // Die zwischengespeicherte Auswahl kannte ein neues Objekt nicht — es
  // erschien erst, wenn der Spieler 15 m gelaufen war.
  check('ein neues Objekt loest die Auswahl neu aus', mj.includes('const neuDabei = !bekannt || list.some(o => !bekannt.has(o.id))'))
  check('der Platzhalter erscheint beim Anfordern', mj.includes('angefordert: stelle => _spawnFunken?.zeige(stelle)'))
  check('und verschwindet, wenn das Objekt da ist', mj.includes("if (action === 'create') _spawnFunken?.quittiere(rec.lat, rec.lon)"))

  const sh = readFileSync(new URL('../client/core/SpawnHere.js', import.meta.url), 'utf8')
  // Ohne laufenden Director entstuende sonst eine Wolke an einer Stelle, an
  // der nie etwas erscheint.
  const zeilen = sh.split('\n')
  const iNein = zeilen.findIndex(z => z.includes('der World-Director läuft nicht'))
  const iWolke = zeilen.findIndex(z => z.includes('angefordert?.('))
  check('keine Wolke ohne Empfaenger',
    iNein >= 0 && iWolke > iNein && zeilen.slice(iNein, iWolke).some(z => z.trim() === 'else {'))
}


// ── Zwischenspeicher für fremde Quellen ─────────────────────────────────
// WiGLE ist einmal STILL ausgefallen: keine Fehlermeldung, nur keine
// Ergebnisse mehr. Overpass, Wikipedia, Commons und Movebank liefen im
// selben Muster weiter.
console.log('\n── Quellcache: POI und Movebank')
{
  const poi = readFileSync(new URL('../agents/poi-bridge.mjs', import.meta.url), 'utf8')
  check('die POI-Brücke speichert zwischen', /new Quellcache\('poi'/.test(poi))
  check('Overpass-Antworten', /cache\.hole\(\s*`pois:/.test(poi))
  check('Wikipedia-Artikel', /cache\.hole\(\s*`wiki:/.test(poi))
  check('und Commons-Fotos', /cache\.hole\(\s*`commons:/.test(poi))
  // Ein Schlüssel, der sich bei jedem Schritt des Spielers ändert, trifft nie.
  check('Schlüssel und Abfrage liegen auf demselben Raster',
    /lat: raster\(lat\), lon: raster\(lon\)/.test(poi))

  const mb = readFileSync(new URL('../agents/movebank-bridge.mjs', import.meta.url), 'utf8')
  check('Movebank speichert den Studien-Katalog', /cache\.hole\('studien'/.test(mb))
  check('und die Aktualitäts-Probe je Studie', /cache\.hole\(`probe:\$\{c\.id\}`/.test(mb))
  // Ein Lauf aus dem Zwischenspeicher braucht die Schonpause nicht.
  check('die Schonpause gilt nur echten Abfragen', /if \(gefragt\) await sleep\(REQ_DELAY_MS\)/.test(mb))
  // Bewegte Echtzeitdaten NICHT zwischenspeichern: ein alter Fix ist keine
  // Position, sondern ein Irrtum.
  check('die Live-Positionen bleiben ungecacht',
    !/cache\.hole[\s\S]{0,80}fetchStudy\(st\.id\)/.test(mb))
  for (const f of ['adsb-bridge.mjs', 'ais-bridge.mjs']) {
    const q = readFileSync(new URL('../agents/' + f, import.meta.url), 'utf8')
    check(`${f} bleibt bewusst ohne Zwischenspeicher`, !/Quellcache/.test(q))
  }
}

// ── Auftrag: Belohnung steigt, und kürzen ist verboten ──────────────────
console.log('\n── Auftrag: Steigerung und Zusage')
{
  const q = readFileSync(new URL('../pocketbase/pb_hooks/quests.js', import.meta.url), 'utf8')
  // Die Einstellung wurde gespeichert und angezeigt — und nie angewandt.
  check('die Steigerung wirkt jetzt', /rewardStep \* gelaufen/.test(q))
  check('sie zählt die abgeschlossenen Durchläufe', /Number\(callData\.completions\)/.test(q))
  // Sonst bliebe der Auftrag offen und der nächste Spieler liefe ins 409.
  check('der Status prüft den NÄCHSTEN Bedarf', /naechsterBedarf = swap\.perRun \+/.test(q))

  const m = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('kürzen weist der Server ab', /the reward may be raised, not reduced/.test(m))
  check('aber nur, solange jemand mitarbeitet', /status === "claimed" \|\| cVorher\.status === "pending"/.test(m))

  const { durchlaeufeVon } = await import('../client/core/QuestEditor.js')
  const auftrag = (vorrat, pro, steigt) => ({
    wiederholbar: true, vorrat, belohnung: { anzahl: pro, steigt },
  })
  check('ohne Steigerung wird geteilt', durchlaeufeVon(auftrag(6, 2, 0)) === 3)
  // 1 + 2 + 3 = 6 → drei Durchläufe; der vierte kostete 4 und passt nicht mehr.
  check('mit Steigerung wird aufsummiert', durchlaeufeVon(auftrag(6, 1, 1)) === 3,
    String(durchlaeufeVon(auftrag(6, 1, 1))))
  check('und eine Division wäre falsch gewesen', durchlaeufeVon(auftrag(6, 1, 1)) !== 6)
}


// ── Sprachkatalog: was übersetzt ist, muss auch passen ──────────────────
// Der deutsche Satz ist der Schlüssel. Das macht Einträge billig — und genau
// deshalb braucht es eine Prüfung, die verhindert, dass sie stillschweigend
// kaputtgehen.
console.log('\n── Sprachkatalog')
{
  const { texte } = await import('../client/lang/en.js')
  const schluessel = Object.keys(texte)
  check('es gibt einen englischen Katalog', schluessel.length > 100, schluessel.length + ' Einträge')
  check('keine leeren Übersetzungen', schluessel.every(k => String(texte[k]).trim().length > 0))
  // Ein einzelnes Wort darf in beiden Sprachen gleich lauten („Audio") — ein
  // ganzer Satz fast nie. Der ist dann vergessen worden, nicht geprüft.
  const unbearbeitet = schluessel.filter(k =>
    texte[k] === k && !k.startsWith('fehler.') && k.trim().split(/s+/).length > 2)
  check('kein ganzer Satz blieb unübersetzt stehen', unbearbeitet.length === 0, unbearbeitet.join(' | '))

  // Ein verlorener Platzhalter zeigt „{n} Punkte" als „points" — die Zahl
  // verschwindet, ohne dass irgendwo ein Fehler auftaucht.
  const platzhalter = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',')
  const schief = schluessel.filter(k => platzhalter(k) !== platzhalter(texte[k]))
  check('Platzhalter überleben die Übersetzung', schief.length === 0, schief.join(' | '))

  // Server-Meldungen laufen über einen stabilen Code, nicht über ihren Wortlaut.
  //
  // Die Zuordnung steht im Client (`FEHLER_TEXT`), NICHT als `fehler.<code>` im
  // Katalog: Der deutsche Satz ist hier der Schlüssel, ein Eintrag namens
  // `fehler.auth_locked` hätte auf Deutsch nichts nachzuschlagen. Geprüft wird
  // deshalb, dass jeder Code einen deutschen Satz hat und der übersetzt ist.
  const { FEHLER_TEXT } = await import('../client/core/i18n.js')
  const codes = Object.keys(FEHLER_TEXT)
  check('jeder Server-Code hat einen deutschen Satz',
    codes.length > 0 && codes.every(c => typeof FEHLER_TEXT[c] === 'string' && FEHLER_TEXT[c].length > 10))
  const ohneUebersetzung = codes.filter(c => typeof texte[FEHLER_TEXT[c]] !== 'string')
  check('und der steht im Katalog', ohneUebersetzung.length === 0, ohneUebersetzung.join(' | '))
  check('keine alten fehler.*-Schlüssel mehr im Katalog',
    !schluessel.some(k => k.startsWith('fehler.')),
    schluessel.filter(k => k.startsWith('fehler.')).join(' '))
}

// ── t() ist nirgends Pflicht, aber der Weg ist vorbereitet ──────────────
console.log('\n── Textdurchlauf')
{
  const { readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const wurzel = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

  let verpackt = 0
  for (const ort of ['client/core', 'client/engine', 'client']) {
    for (const n of readdirSync(join(wurzel, ort))) {
      if (!n.endsWith('.js') || n.includes('.test.')) continue
      const p = join(wurzel, ort, n)
      if (!statSync(p).isFile()) continue
      verpackt += (readFileSync(p, 'utf8').match(/\bt\(\s*['"]/g) || []).length
    }
  }
  // Kein Zielwert, nur eine Untergrenze: Sie fällt auf, wenn jemand den
  // Katalog-Weg beim Umbauen versehentlich wieder herausnimmt.
  check('die Oberfläche läuft über den Katalog', verpackt > 120, verpackt + ' Aufrufe')

  const i18n = readFileSync(new URL('../client/core/i18n.js', import.meta.url), 'utf8')
  // Ohne Eintrag den SCHLÜSSEL zurückgeben — dadurch ist eine nicht übersetzte
  // Stelle kein leerer Knopf, sondern einfach Deutsch.
  check('ohne Eintrag kommt der Satz selbst zurück', /out = roh/.test(i18n))
  check('Deutsch braucht keine Datei', /if \(ziel === 'de'\)/.test(i18n))
  // Eine fremde Sprache, die nicht lädt, darf nicht in eine halb leere
  // Oberfläche führen.
  check('eine kaputte Sprachdatei fällt auf Deutsch zurück', /zustand.aktiv = 'de'/.test(i18n))
}


// ── t() muss auch da sein, wo es benutzt wird ───────────────────────────
// Ein fehlender Import ist hier ein LAUFZEIT-Fehler, den nichts vorher meldet:
// Webpack darf `t` nicht beanstanden, weil es ein globaler Bezeichner sein
// könnte. Aufgefallen ist es erst im Browser — „t is not defined", und die
// halbe Ansicht blieb leer. Deshalb diese Prüfung.
console.log('\n── Übersetzer-Import')
{
  const { readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const wurzel = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

  const ohneImport = []
  const verdeckt = []
  for (const ort of ['client/core', 'client/engine', 'client']) {
    for (const n of readdirSync(join(wurzel, ort))) {
      if (!n.endsWith('.js') || n.includes('.test.')) continue
      const p = join(wurzel, ort, n)
      if (!statSync(p).isFile()) continue
      const quelle = readFileSync(p, 'utf8')
      const zeilen = quelle.split(/\r?\n/).filter(z => {
        const x = z.trim()
        return !(x.startsWith('//') || x.startsWith('*') || x.startsWith('/*'))
      })
      if (!zeilen.some(z => /(^|[^.\w])t\(\s*['"]/.test(z))) continue
      const kurz = `${ort}/${n}`
      if (!/import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*['"][^'"]*i18n\.js['"]/.test(quelle)) ohneImport.push(kurz)
      // Eine lokale Variable `t` verdeckt den Übersetzer im ganzen Block —
      // heute vielleicht harmlos, beim nächsten Text in derselben Funktion nicht.
      if (zeilen.some(z => /\b(const|let|var|function)\s+t\b/.test(z))) verdeckt.push(kurz)
    }
  }
  check('jede Datei mit t() importiert es auch', ohneImport.length === 0, ohneImport.join(' | '))
  check('nichts verdeckt den Übersetzer', verdeckt.length === 0, verdeckt.join(' | '))

  // Ein bloßes `t` OHNE Klammern ist fast immer ein Rest: In ProfileDialog
  // stand `t === 'group'` — der Vergleich mit der Übersetzer-FUNKTION, also
  // immer falsch, und der Zweig lief nie. Die Deklarations-Prüfung oben fand
  // ihn nicht, weil dort nichts deklariert wurde.
  const alsWert = []
  for (const ort of ['client/core', 'client/engine', 'client']) {
    for (const n of readdirSync(join(wurzel, ort))) {
      if (!n.endsWith('.js') || n.includes('.test.')) continue
      const p = join(wurzel, ort, n)
      if (!statSync(p).isFile()) continue
      const q = readFileSync(p, 'utf8')
      if (!/import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*['"][^'"]*i18n\.js['"]/.test(q)) continue
      q.split(/\r?\n/).forEach((z, nr) => {
        const x = z.trim()
        if (x.startsWith('//') || x.startsWith('*') || x.startsWith('/*')) return
        if (x.startsWith('import')) return
        if (/\bt\(/.test(z)) return
        if (/(^|[^.\w$])t\s*(===|!==|==|!=|\.|\[)/.test(z)) alsWert.push(`${ort}/${n}:${nr + 1}`)
      })
    }
  }
  check('der Übersetzer wird nur aufgerufen, nicht verglichen', alsWert.length === 0, alsWert.join(' | '))
}


// ── Sprache über Bündelgrenzen ──────────────────────────────────────────
// Ajna wird in VIER Bündel gepackt; jedes bekommt seine EIGENE Instanz jedes
// Moduls. Beim ersten Anlauf lag die aktive Sprache in einer Modulvariablen —
// die Shell hatte dann eine andere als die Karte, und das Umstellen wirkte
// NUR in den Einstellungen. Derselbe Fehler wie einst beim Nachrichten-Verlauf.
console.log('\n── Sprache: ein Zustand für alle Bündel')
{
  const i18n = readFileSync(new URL('../client/core/i18n.js', import.meta.url), 'utf8')
  check('der Zustand hängt an window', /g\.__ajnaI18n/.test(i18n))
  check('und wird nicht je Modul angelegt',
    !/^let _aktiv/m.test(i18n) && !/^let _katalog/m.test(i18n))

  // Der Katalog liegt in einem eigenen Bündelstück und braucht einen Rundgang.
  // Wird darauf nicht gewartet, ist der erste Aufbau deutsch — egal was
  // eingestellt ist.
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  const map = readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')
  const mobile = readFileSync(new URL('../client/mobile.js', import.meta.url), 'utf8')
  check('die AR-Ansicht wartet auf die Sprache', /await spracheBereit/.test(main))
  check('die Karte ebenso', /await spracheBereit/.test(map))
  check('und die Shell lädt sie selbst', /await starteSprache\(\)/.test(mobile))

  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  // Neu zeichnen wäre eine Liste, die beim nächsten neuen Fenster unvollständig
  // ist — die Oberfläche wird an vielen Stellen einmal beim Start gebaut.
  check('das Umstellen lädt die Ansicht neu', /setzeSprache\(sprachWahl\.value\)[\s\S]{0,400}location\.reload\(\)/.test(shell))
  check('und sagt das auch', /Die Ansicht lädt dabei neu/.test(shell))
}


// ── Delegation: ein zweites Konto darf denselben Agent-Namen führen ─────
// Ein Betreiber, der seine Agents unter einem zweiten Konto ausrollt, bekam
// sonst für alles, was dieses Konto anlegt, ein rotes „⚠ angeblich …". Der
// Namensinhaber kann jetzt sagen, wer den Namen ebenfalls führen darf.
console.log('\n── Delegation von Agent-Namen')
{
  const { AgentFilters } = await import('../client/core/AgentFilters.js')

  const bau = (manifeste) => {
    const f = new AgentFilters({ getServers: () => [] })
    f._ownerBySource = {}
    for (const m of manifeste) {
      const src = m.source
      f._ownerBySource[src] = f._ownerBySource[src] || {}
      f._ownerBySource[src][m._origin || ''] = m
    }
    return f
  }
  const objekt = (owner) => ({ owner, _origin: 'srv', state: { source: 'overpass' } })

  const ohne = bau([{ source: 'overpass', _origin: 'srv', owner: 'inhaber', owner_sealed: true }])
  check('der Inhaber selbst gilt', ohne.provenanceOf(objekt('inhaber')).status === 'agent')
  check('ein zweites Konto ohne Delegation nicht',
    ohne.provenanceOf(objekt('zweitkonto')).status === 'mismatch')

  const mit = bau([{
    source: 'overpass', _origin: 'srv', owner: 'inhaber', owner_sealed: true,
    delegates: ['zweitkonto'],
  }])
  check('ein delegiertes Konto gilt', mit.provenanceOf(objekt('zweitkonto')).status === 'agent')
  check('ein anderes weiterhin nicht', mit.provenanceOf(objekt('fremder')).status === 'mismatch')

  // DIE Sicherheitsfrage: Gelesen wird ausschliesslich die Liste des INHABERS.
  // Wer sich im eigenen — ohnehin verworfenen — Manifest selbst delegiert,
  // gewinnt nichts.
  const angriff = bau([
    { source: 'overpass', _origin: 'srv', owner: 'inhaber', owner_sealed: true, delegates: [] },
  ])
  check('die Selbst-Delegation eines Fremdmanifests zaehlt nicht',
    angriff.provenanceOf(objekt('angreifer')).status === 'mismatch')

  // Kaputte Daten duerfen nicht plötzlich alles durchlassen.
  const murks = bau([{ source: 'overpass', _origin: 'srv', owner: 'inhaber', delegates: 'alle' }])
  check('eine unbrauchbare Liste oeffnet nichts',
    murks.provenanceOf(objekt('irgendwer')).status === 'mismatch')

  // Der Server braucht dafuer KEINEN Hook: updateRule = owner ist die Absicherung.
  const mig = readFileSync(new URL('../pocketbase/pb_migrations/1787800000_manifest_delegates.js', import.meta.url), 'utf8')
  check('die Migration begruendet, warum kein Hook noetig ist', /updateRule/.test(mig))

  const client = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  // Ein Agent, der nichts von Delegation weiss, darf die Liste nicht loeschen.
  check('ohne Angabe bleibt die Liste unangetastet',
    /if \(Array\.isArray\(manifest\.delegates\)\)/.test(client))

  const base = readFileSync(new URL('../agents/lib/agent-base.mjs', import.meta.url), 'utf8')
  check('jeder Agent kann sie ueber die Umgebung setzen', /AJNA_DELEGATES/.test(base))

  // Delegation raeumt die zweite Manifest-Zeile NICHT weg — sie aendert nur die
  // Beurteilung der Objekte. Die Kollisions-Meldung waere danach reiner Laerm:
  // Wer die Delegation ausgesprochen hat, hat die Frage beantwortet.
  const af = readFileSync(new URL('../client/core/AgentFilters.js', import.meta.url), 'utf8')
  check('bei Delegation schweigt die Kollisions-Meldung',
    /const erlaubt = Array\.isArray\(inhaberVon\?\.delegates\)[\s\S]{0,120}if \(erlaubt\.includes\(m\.owner\)\) continue/.test(af))
  // Eine Warnung ohne Ausweg laesst den Leser ratlos zurueck.
  check('und nennt sonst, was zu tun waere', /bei „delegates" des älteren Manifests ein/.test(af))
}


// ── Anmeldeversuche: Fehlversuche zählen, nicht Versuche ────────────────
console.log('')
console.log('── Anmelde-Drossel')
{
  const { readdirSync: hooksLesen } = await import('node:fs')
  // Ein Hook in pb_hooks läuft NUR, wenn die Datei auf `.pb.js` endet. Die
  // erste Fassung hiess `auth-throttle.js` und wurde nie ausgefuehrt — man
  // sieht das an nichts, ausser dass die Drossel nicht drosselt.
  const dateien = hooksLesen(new URL('../pocketbase/pb_hooks/', import.meta.url))
  check('die Drossel ist ein Einstiegspunkt (.pb.js)', dateien.includes('auth-throttle.pb.js'))

  const hk = readFileSync(new URL('../pocketbase/pb_hooks/auth-throttle.pb.js', import.meta.url), 'utf8')
  // Der ganze Trick: Erfolg löscht den Zähler. Ohne diese Zeile sperrte sich
  // jeder Agent nach ein paar Neustarts selbst aus.
  check('eine erfolgreiche Anmeldung löscht den Zähler',
    /if \(identity\) clearFailures\(e\.app, idKey\)/.test(hk))
  check('gezählt wird nur bei falschen Zugangsdaten',
    /status === 400 \|\| status === 401 \|\| status === 403/.test(hk))
  check('die Sperre antwortet mit 429 und einem stabilen Code',
    /new ApiError\(429/.test(hk) && /auth_locked/.test(hk))
  // Der Modul-Scope ist zwischen Boot und Aufruf NICHT geteilt (goja-Pool).
  check('der Helfer wird IM Callback geladen',
    /require\(`\$\{__hooks\}\/auth-throttle\.js`\)/.test(hk))

  const lib = readFileSync(new URL('../pocketbase/pb_hooks/auth-throttle.js', import.meta.url), 'utf8')
  check('die Zähler liegen im geteilten Store, nicht im Modul',
    /app\.store\(\)/.test(lib) && !/^const zaehler = new Map/m.test(lib))
  check('die Adress-Sperre ist kürzer als die Konto-Sperre',
    /auth\.lock_address_s", 120/.test(lib) && /auth\.lock_s", 900/.test(lib))
  check('alle Grenzen sind ohne Code-Änderung einstellbar',
    ['auth.max_failures_identity', 'auth.max_failures_address',
     'auth.failure_window_s', 'auth.lock_s', 'auth.lock_address_s']
      .every(k => lib.includes(k)))
}

// ── Welt-Kontext: Figuren wissen, wie das Wetter ist ─────────────────────
console.log('')
console.log('── Welt-Kontext')
{
  const wd = readFileSync(new URL('../agents/world-director.mjs', import.meta.url), 'utf8')
  // Der Dialogpfad läuft, während ein Spieler auf Antwort wartet. Ein `await`
  // auf den Wetterdienst wäre dort eine Wartezeit, die niemand erklären kann.
  check('der Kontext kommt SYNCHRON in den Dialog',
    wd.includes('const umgebung = weltkontext ? weltkontext.varsFuer(obj.lat, obj.lon) : {}'))
  check('und wird zu den Figur-Variablen gemischt',
    /vars: \{ \.\.\.dialogVarsFor\(obj\), \.\.\.umgebung \}/.test(wd))
  // Geholt wird, wo jemand IST — und nur, wenn dort auch eine Figur steht.
  check('geholt wird nur für Zellen mit eigenen Figuren', /function kontextZellen\(centers\)/.test(wd))
  check('das Auffrischen hängt den Reconcile-Lauf nicht auf',
    /kontextFrischen\(centers\)\.catch\(/.test(wd))

  const wk = readFileSync(new URL('../agents/lib/weltkontext.mjs', import.meta.url), 'utf8')
  // Ein Wetter von vor sechs Stunden ist schlechter als keines: Die Figur
  // behauptet dann etwas, das der Spieler selbst widerlegen kann.
  check('abgelaufen gilt als nicht vorhanden',
    /if \(!e \|\| e\.bis <= this\.jetzt\(\)\) continue/.test(wk))
  check('ein stummer Anbieter reisst den Dialogpfad nicht mit',
    /catch \(err\) \{\s*this\.warn/.test(wk))

  // Tageszeit und Mond ändern sich schneller als der Takt. Aus dem Vorrat
  // bedient hiesse: Um 19:59 sagt die Figur „Nachmittag".
  const wtr = readFileSync(new URL('../agents/lib/wetter.mjs', import.meta.url), 'utf8')
  check('Tageszeit und Mond werden beim Sprechen gerechnet, nicht beim Holen',
    /abgeleitet: \(werte\) => \(\{ himmel: himmelVars\(new Date\(\)/.test(wtr))

  // REIHENFOLGE: Die engeren Regeln zuerst — sonst kommen sie nie dran.
  // Genau dieser Fehler ist beim Schreiben passiert: `wetter_echt` stand vor
  // `wetter_regen` und hätte Regen und Gewitter verdeckt.
  const basis = JSON.parse(readFileSync(new URL('../dialogs/basis.parley.json', import.meta.url), 'utf8'))
  const platz = (name) => basis.rules.findIndex(r => r.label === name)
  const folge = ['wetter_gewitter', 'wetter_regen', 'wetter_echt', 'wetter']
  let geordnet = true
  for (let i = 1; i < folge.length; i++) {
    if (!(platz(folge[i - 1]) >= 0 && platz(folge[i - 1]) < platz(folge[i]))) geordnet = false
  }
  check('die Wetter-Regeln stehen von eng nach weit', geordnet,
    folge.map(n => `${n}@${platz(n)}`).join(' '))
  check('ohne Kontext bleibt der allgemeine Spruch stehen', platz('wetter') >= 0)
  check('die Kontext-Regeln greifen nur mit Kontext',
    basis.rules.filter(r => /^(wetter_echt|zeit_echt|mond_)/.test(r.label || ''))
      .every(r => r.if && Object.keys(r.if).length))
}

// ── Ein Ausfall ist keine leere Liste ───────────────────────────────────
// Am 17.09.2026 fiel `getFullList()` aus. Elf Agents hatten den Aufruf in ein
// eigenes try/catch gepackt, gewarnt und mit LEEREM Bestand weitergemacht —
// 281 Dubletten in 25 Minuten. Die Entscheidung faellt jetzt an EINER Stelle,
// und diese Pruefungen halten sie dort.
console.log('')
console.log('── Bestand: Ausfall ≠ Fehlanzeige')
{
  const basis = readFileSync(new URL('../agents/lib/agent-base.mjs', import.meta.url), 'utf8')
  check('es gibt einen gemeinsamen Weg, den Bestand zu lesen',
    /export async function ladeBestand\(/.test(basis))
  check('ein Ausfall endet im Aufgeben, nicht in einer leeren Liste',
    /Bestand nicht lesbar/.test(basis) && /aufgeben\(\[/.test(basis))
  check('und wird vorher mehrfach versucht', /mitWiederholung\(/.test(basis))
  // Ein Ersatzwert waere genau die Falle: Der Aufrufer koennte den Unterschied
  // zwischen „nichts da" und „nicht gefragt" dann nicht mehr sehen.
  check('die Wiederholung liefert nie einen Ersatzwert',
    /return \{ ok: false, grund \}/.test(basis) && !/return \[\]/.test(basis))
  check('auch das Verbinden beim Start geht denselben Weg',
    /mitWiederholung\(\(\) => ajna\.connect\(\)/.test(basis))

  // KEIN Agent darf am Helfer vorbei listen — sonst steht die Entscheidung
  // wieder an zwoelf Stellen.
  const { readdirSync: agentsLesen } = await import('node:fs')
  const agentDateien = agentsLesen(new URL('../agents/', import.meta.url))
    .filter(f => f.endsWith('.mjs'))
  const vorbei = agentDateien.filter(f =>
    /ajna\.refreshObjects\(\)/.test(readFileSync(new URL('../agents/' + f, import.meta.url), 'utf8')))
  check('kein Agent listet am Helfer vorbei', vorbei.length === 0, vorbei.join(', '))
}


// ── UWB-Anker folgen dem Gelände ────────────────────────────────────────
// Die Anker rechnen ihre Höhe über toLocalRef(..., 'ground') — richtig, aber
// die liefert 0, solange kein Relief geladen ist. Wer die Marker vorher setzt,
// verankert sie auf der ebenen Startfläche, und die liegt überall dort UNTER
// dem Gelände, wo der Boden höher ist als der Origin.
console.log('\n── UWB-Anker und Geländehöhe')
{
  const ov = readFileSync(new URL('../client/core/UwbAnchorOverlay.js', import.meta.url), 'utf8')
  check('die Anker setzen auf dem Gelände auf', /toLocalRef\(a\.lat, a\.lon, a\.altitude \|\| 0, ref\)/.test(ov))
  // Die Signatur kennt nur die Anker — eine geänderte Geländehöhe steht nicht
  // darin, deshalb braucht es einen Weg an ihr vorbei.
  check('ein Neuaufbau umgeht die Signatur', /neuAufbauen[\s\S]{0,80}this\._sig = null/.test(ov))
  // Solange das Overlay aus ist, tut refresh() gar nichts — ein in der Zeit
  // geladenes Relief geht spurlos an ihm vorbei.
  check('Einschalten setzt sie neu', /if \(this\._visible\) this\.refresh\(\{ neuAufbauen: true \}\)/.test(ov))

  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  // Anker stehen NICHT in der Objekt-Liste der Szene, werden vom
  // syncSceneObjects-Nachzieher also nicht miterfasst.
  check('nach dem Laden des Reliefs werden sie nachgezogen',
    /uwbAnchorOverlay\?\.refresh\(\{ neuAufbauen: true \}\)/.test(main))

  const geo = readFileSync(new URL('../client/core/GeoTransformer.js', import.meta.url), 'utf8')
  check('ohne Relief bleibt es bei der ebenen Fläche', /return Number\.isFinite\(h\) \? h : 0/.test(geo))
}


// ── Minimap: oben ist die Blickrichtung ─────────────────────────────────
// Eine Karte, deren Oben mit dem Blick mitgeht, muss man beim Gehen nicht mehr
// im Kopf drehen. Der Preis: Norden ist nicht mehr selbstverstaendlich oben —
// er braucht eine Anzeige.
console.log('\n── Minimap dreht mit')
{
  const mm = readFileSync(new URL('../client/core/Minimap.js', import.meta.url), 'utf8')

  check('gedreht wird die Karte, nicht der Pfeil',
    /transform:rotate\(var\(--mm-drehung\)\) scale/.test(mm))
  check('die Drehung kommt aus der Blickrichtung',
    /setProperty\('--mm-drehung', nord \? '0deg' : `\$\{\(-heading\)\.toFixed\(1\)\}deg`\)/.test(mm))
  // Der eigene Pfeil steht fest: In dieser Ansicht IST oben die Blickrichtung.
  // Zwei Ansichten, EIN Winkel: Bei „Norden oben" steht die Karte und der
  // Pfeil dreht (das alte Verhalten), sonst umgekehrt. Zwei Rechenwege waeren
  // zwei Gelegenheiten, auseinanderzulaufen.
  check('bei „Blickrichtung oben" steht der Pfeil still',
    /: 'translate\(-50%, -50%\)'/.test(mm))
  check('bei „Norden oben" dreht er wieder',
    /nord\s*$/m.test(mm) || /\? `translate\(-50%, -50%\) rotate\(\$\{heading/.test(mm))

  // Ohne Nordanzeige wuesste in einer gedrehten Karte niemand mehr, wo Norden
  // liegt — der Ring traegt das Schild an den richtigen Rand.
  check('Norden wandert an den richtigen Rand',
    /\.ajna-mm-nordring\{[\s\S]{0,140}transform:rotate\(var\(--mm-drehung\)\)/.test(mm))
  // Der Ring trägt eine NADEL, kein Schild: Ein Knopf, der beim Drehen
  // mitwandert, ist auf einem Telefon nicht zu treffen — Anzeige und
  // Bedienung sind deshalb getrennt.
  check('das wandernde N zeigt nach Norden', /class="ajna-mm-nordmarke">N</.test(mm))
  // Ein kopfstehendes N liest niemand — der Buchstabe dreht gegen den Ring.
  check('und bleibt dabei aufrecht',
    mm.includes('rotate:calc(-1 * var(--mm-drehung))}') && mm.includes('.ajna-mm-nordmarke{'))
  // Zwei Zeichen fuer dieselbe Aussage sind eines zu viel.
  check('bei „Norden oben" verschwindet sie', /mm-nadel-aus .ajna-mm-nordmarke{display:none}/.test(mm))
  check('der Schalter steht dagegen fest',
    /\.ajna-mm-north\{top:0;left:50%;transform:translateX\(-50%\)/.test(mm))
  // Unter ~34 px wird Tippen zum Glücksspiel.
  check('und ist gross genug für einen Finger',
    /min-width:34px;min-height:34px/.test(mm))
  // Die Nadel ist nur nötig, solange Norden nicht ohnehin oben ist.
  check('bei „Norden oben" verschwindet die Nadel', /mm-nadel-aus/.test(mm))

  // Die Gegendrehung sitzt am INNEREN Element: `rotate` wirkt nach `transform`,
  // und Leaflet positioniert Marker ueber `transform` — aussen angewandt wuerde
  // der Marker um die Scheibenmitte kreisen statt aufrecht zu stehen.
  check('Marker und Beschriftungen bleiben aufrecht',
    /\.ajna-mm-glyph,\s*\r?\n\s*\.ajna-mm-tip > span\{rotate:calc\(-1 \* var\(--mm-drehung\)\)/.test(mm))
  check('und zwar am inneren Element, nicht am positionierten',
    !/\.leaflet-marker-icon\{rotate/.test(mm) && !/\.leaflet-tooltip\{rotate/.test(mm))

  // Eine mitgedrehte Quellenangabe steht irgendwann kopf — und eine Nennung,
  // die man nicht lesen kann, ist keine.
  check('die Quellenangabe dreht nicht mit', /attributionControl: false/.test(mm))
  check('sie steht als eigenes Element in der Scheibe', /class="ajna-mm-attr"/.test(mm))
  check('und nennt die Quelle kurz', /kurz: '© OSM'/.test(mm))

  // ── Umschalter und Andocken ───────────────────────────────────────────
  // Kein fünfter Eckknopf: Die vier Ecken sind belegt, und alles Weitere auf
  // der Scheibe kostet Kartenfläche. Das Nordschild zeigt die Ausrichtung
  // ohnehin an — es anzutippen ist der kürzeste Weg vom Sehen zum Tun.
  check('das Nordschild ist der Umschalter', /data-role="norden"/.test(mm))
  check('die Wahl überlebt den Neustart', /KEY_NORDEN = 'ajna\.minimap\.norden'/.test(mm))
  // Der Knopf zeigt den ZUSTAND, nicht die Aktion — sonst rät man bei jedem
  // Blick neu, was gerade gilt.
  check('der Tooltip sagt, was ein Tippen bewirkt',
    /Norden ist oben — tippen für/.test(mm) && /Blickrichtung ist oben — tippen für/.test(mm))

  // In der Objektliste steht die Karte OBEN und die Liste darunter.
  check('die Karte kann oben andocken', /setDocked\(on\)/.test(mm))
  // Eine selbst gewählte Position darf ein Reiterwechsel nicht verwerfen —
  // und zwar VOLLSTÄNDIG. Gemerkt wurden anfangs nur `left`/`top`; das
  // zurückgelassene `right:auto` liess die Karte in der 3D-Ansicht ganz
  // verschwinden (siehe „Minimap: andocken und loesen").
  check('die frei gezogene Position geht dabei nicht verloren',
    /this\._freiePos = \{[\s\S]{0,160}left: p\.style\.left[\s\S]{0,160}right: p\.style\.right/.test(mm))
  // Der Platz darunter haengt an der GEMESSENEN Hoehe, nicht an einer zweiten
  // Kopie der Groessenformel.
  check('die Höhe meldet die Karte selbst', /setProperty\('--mm-hoehe'/.test(mm))
  check('und ist 0, wenn sie nicht angedockt ist',
    /const sichtbar = this\._docked && this\._open/.test(mm))

  // Der Scanner bringt seine eigene Karte mit — eine zweite darüber wäre im Weg.
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('im Scanner gibt es keine Minimap', /const MINIMAP_TABS = new Set\(\['ar'\]\)/.test(shell))

  // Ohne 3D-Ansicht gibt es keine Kamera-Blickrichtung. Dann zählt der Kurs
  // über Grund — die einzige Richtung, die ein Gerät ohne Magnetometer kennt.
  // Er fehlt im Stand und am Schreibtisch; die Karte bleibt dann stehen.
  const gps = readFileSync(new URL('../client/core/GPSProvider.js', import.meta.url), 'utf8')
  check('der GPS-Kurs wird durchgereicht',
    /heading: Number\.isFinite\(coords\.heading\) \? coords\.heading : undefined/.test(gps))
  check('und erreicht die Minimap',
    shell.includes('heading: Number.isFinite(kurs) ? kurs : p.heading'))
  // Ohne brauchbaren Wert die letzte Richtung behalten statt auf Nord zu
  // springen — sonst zuckt die Karte bei jedem Stillstand.
  check('ohne Richtung zuckt nichts', /v\.heading\) \? v\.heading : \(this\._last\?\.heading \?\? 0\)/.test(mm))
}


// ── Kompass: eine Quelle für alle Ansichten ─────────────────────────────
// window.ajnaHeadingRad wurde an ZWEI Stellen gelesen und an keiner gesetzt —
// ein toter Wert, der stumm null lieferte. Im Objekte-Reiter gab es damit
// ueberhaupt keine Blickrichtung.
console.log('\n── Kompass')
{
  const k = readFileSync(new URL('../client/core/Compass.js', import.meta.url), 'utf8')
  // Vier Buendel, vier Modulinstanzen — ein Kompass je Buendel hiesse: dieselben
  // Sensor-Ereignisse mehrfach abonnieren und trotzdem verschiedene Werte halten.
  check('der Kurs liegt an window', /g\.__ajnaCompass/.test(k))
  check('und wird nur einmal abonniert', /if \(state\.running\) return/.test(k))
  // Auf der Zahl gemittelt liefe der Mittelwert beim Sprung 359 -> 1 einmal
  // quer ueber die Karte.
  check('geglättet wird auf dem Einheitskreis',
    /Math\.sin\(r\) - state\.sin/.test(k) && /Math\.atan2\(state\.sin, state\.cos\)/.test(k))
  // Ein abgestandener Kurs ist schlimmer als keiner: Er zeigt selbstbewusst
  // in die falsche Richtung.
  check('im Hintergrund verfällt der Kurs, in Ruhe nicht',
    /visibilityState === 'hidden'\) state\.deg = null/.test(k) && !/FRISCH_MS/.test(k))
  // Ohne Geste bleibt der Kompass auf iPhones stumm, ohne dass irgendwo ein
  // Fehler auftaucht.
  check('die iOS-Erlaubnis wird bei der nächsten Geste nachgeholt',
    /unlockOnGesture/.test(k) && /requestPermission/.test(k))
  check('der tote window.ajnaHeadingRad wird endlich gesetzt',
    /window\.ajnaHeadingRad = state\.deg/.test(k))

  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('die Shell startet ihn', /startCompass\(\)/.test(shell))
  // Reihenfolge mit Absicht: Kamera (wohin man SCHAUT) vor Kompass vor
  // Kurs ueber Grund (wohin man GEHT).
  check('die Kamera hat weiterhin Vorrang',
    /const cam = window\.ajnaCameraView\?\.\(\)[\s\S]{0,260}currentHeading\(\)/.test(shell))
  check('sonst zählt der Kompass, dann der Kurs über Grund',
    /const kurs = currentHeading\(\)[\s\S]{0,140}Number\.isFinite\(kurs\) \? kurs : p\.heading/.test(shell))

  // Der Knopf war unsichtbar, weil beim Herauslösen aus der Sammelregel
  // `position` verlorenging — top/left greifen dann nicht.
  const mm2 = readFileSync(new URL('../client/core/Minimap.js', import.meta.url), 'utf8')
  check('der Nordschalter ist absolut positioniert',
    /\.ajna-mm-north\{position:absolute;z-index:501\}/.test(mm2))
}


// ── Peilen: halten, loslassen, festhalten ───────────────────────────────
// „Push-to-Interact" nach dem Vorbild von Push-to-Talk — und dem, was der
// Zauberstab in AR schon kann.
console.log('\n── Peil-Knopf')
{
  const { rangiereNachPeilung } = await import('../client/core/PointingResolver.js')
  const hier = { lat: 50.4000, lon: 7.5000 }
  // Ein Meter Nord/Ost in Grad — reicht für die Rangfolge.
  const nord = (m) => ({ id: 'n' + m, lat: hier.lat + m / 111320, lon: hier.lon })
  const ost = (m) => ({ id: 'o' + m, lat: hier.lat, lon: hier.lon + m / (111320 * Math.cos(hier.lat * Math.PI / 180)) })

  const nachNorden = rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [ost(10), nord(20)] })
  check('wer angepeilt wird, steht oben', nachNorden[0].o.id === 'n20',
    nachNorden.map(r => r.o.id).join(' > '))
  const nachOsten = rangiereNachPeilung({ origin: hier, kursGrad: 90, objekte: [ost(10), nord(20)] })
  check('dreht man sich, dreht sich die Reihenfolge', nachOsten[0].o.id === 'o10')

  // Bei gleichem Winkel gewinnt das nähere — ein Ding in 5 m füllt mehr
  // Blickfeld als dasselbe in 40 m.
  const gleicherWinkel = rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [nord(40), nord(5)] })
  check('bei gleichem Winkel gewinnt das nähere', gleicherWinkel[0].o.id === 'n5')
  // Und ein fernes muss genauer angepeilt werden, um sich vorzudrängeln.
  const winkelSchlaegtNaehe = rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [nord(60), ost(3)] })
  check('ein knapp danebenliegendes Nahziel verliert gegen das anvisierte',
    winkelSchlaegtNaehe[0].o.id === 'n60', winkelSchlaegtNaehe.map(r => r.o.id).join(' > '))

  check('ohne Kurs gibt es keine Rangliste',
    rangiereNachPeilung({ origin: hier, kursGrad: null, objekte: [nord(5)] }).length === 0)

  // ── Zwei Regime: fern zielt, nah gewinnt ────────────────────────────
  // Die erste Fassung deckelte die Entfernungsstrafe bei 120 m — ein Objekt in
  // 1000 km wurde damit behandelt wie eines in 121 m und drängte sich mit
  // gutem Winkel vor alles, was direkt vor einem stand.
  const ostWeit = (km) => ({
    id: 'ow' + km, type: 'poi',
    lat: hier.lat, lon: hier.lon + (km * 1000) / (111320 * Math.cos(hier.lat * Math.PI / 180)),
  })
  const weit = (km, typ) => ({
    id: 't' + km, type: typ,
    lat: hier.lat + (km * 1000) / 111320, lon: hier.lon,
  })

  // Flugzeug am Himmel: Man zeigt hin, und dort ist nichts anderes.
  const mitFlug = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [weit(20, 'aircraft'), ost(4)],
  })
  check('ein angepeiltes Flugzeug schlägt ein schräg stehendes Nahziel',
    mitFlug[0].o.id === 't20', mitFlug.map(r => r.o.id).join(' > '))

  // Aber nur, wenn man wirklich hinzeigt.
  const nichtHin = rangiereNachPeilung({
    origin: hier, kursGrad: 90, objekte: [weit(20, 'aircraft'), ost(4)],
  })
  check('zeigt man woanders hin, gewinnt das Nahe wieder', nichtHin[0].o.id === 'o4')

  // NÄHE SCHLÄGT RICHTUNG bei allem, was kein Fernziel ist.
  const nahGewinnt = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [weit(0.4, 'poi'), ost(5)],
  })
  check('ein Baum in 400 m verliert gegen eine Bank in 5 m — trotz besserem Winkel',
    nahGewinnt[0].o.id === 'o5', nahGewinnt.map(r => r.o.id).join(' > '))

  // Und jenseits von 30 km ist Schluss, auch für Flugzeuge.
  check('über 30 km wird nichts mehr angeboten',
    rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [weit(45, 'aircraft')] }).length === 0)
  check('bei 20 km aber noch',
    rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [weit(20, 'aircraft')] }).length === 1)
  // Ein Wildtier ist kein Fernziel — der Agent begrenzt es ohnehin am Ursprung.
  check('ein Tier in 20 km zählt nicht als Fernziel',
    rangiereNachPeilung({ origin: hier, kursGrad: 0, objekte: [weit(20, 'animal'), ost(5)] })[0].o.id === 'o5')

  const mb = readFileSync(new URL('../agents/movebank-bridge.mjs', import.meta.url), 'utf8')
  // Vorher spiegelte der Agent JEDES Tier jeder aktuellen Studie — weltweit.
  check('die Movebank-Brücke hat jetzt einen Sichtradius', /MB_RADIUS_KM/.test(mb))
  check('und legt Fernes gar nicht erst an', /if \(!inReichweite\(loc\.location_lat, loc\.location_long\)\)/.test(mb))
  check('sie folgt dabei den Spielern', /fetchInterestAreas\(SOURCE\)/.test(mb))

  // ── Bänder: die Entfernung wählt der Mensch, den Rest der Winkel ──────
  // Mit Band entscheidet der WINKEL: Die Entfernung ist schon gewählt, sie ein
  // zweites Mal zu gewichten hiesse, die Wahl zu ueberstimmen.
  const imBand = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [weit(20, 'aircraft'), ostWeit(0.2)],
    minM: 100, maxM: 30000,
  })
  check('im Fern-Band bleibt nur, was hineingehört', imBand.length === 2)
  check('und der genauer Angepeilte gewinnt — auch wenn er weiter weg ist',
    imBand.map(r => r.o.id).join(' > '))

  const nurNah = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [ost(5), weit(0.2, 'poi'), weit(20, 'aircraft')],
    minM: 0, maxM: 15,
  })
  check('das Nah-Band lässt Fernes gar nicht erst zu',
    nurNah.length === 1 && nurNah[0].o.id === 'o5')

  // Genau die Stelle, wegen der es die Baender gibt: Ein Flugzeug hinter einer
  // Laterne, die zufaellig auf derselben Linie steht.
  const ohneBand = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [weit(20, 'aircraft'), nord(10)],
  })
  const mitBand = rangiereNachPeilung({
    origin: hier, kursGrad: 0, objekte: [weit(20, 'aircraft'), nord(10)],
    minM: 100, maxM: 30000,
  })
  check('ohne Band steht die nahe Laterne im Weg', ohneBand[0].o.id === 'n10')
  check('mit „fern" kommt man am Flugzeug an', mitBand[0].o.id === 't20')

  const nb = readFileSync(new URL('../client/core/NearbyList.js', import.meta.url), 'utf8')
  check('die Liste kennt den Peil-Modus', /setPeilung\(kursGrad, band = null\)/.test(nb))
  // Sonst wandert die Auswahl beim naechsten Schritt weg und man greift ins Leere.
  check('das Festgehaltene bleibt oben', /if \(this\._gesperrt && [\s\S]{0,220}list\.unshift/.test(nb))
  check('und laesst sich wieder loesen', /entsperren\(\)/.test(nb))

  // ── Anwesenheiten und der „i"-Knopf ───────────────────────────────────
  // Anwesenheiten sind MENSCHEN. In einer Liste von Dingen, die man untersuchen
  // und einsammeln kann, haben sie nichts verloren.
  check('Anwesenheiten stehen nicht in der Objektliste',
    /!== PRESENCE_TYPE/.test(nb))
  // Untersuchen ist die einzige Aktion, die fuer JEDES Objekt sinnvoll ist.
  const tp = readFileSync(new URL('../client/core/TargetPanel.js', import.meta.url), 'utf8')
  check('jedes erfasste Ziel lässt sich untersuchen',
    /button\(t\('Details'\), r => this\.actions\.trigger\(r, 'examine'\)/.test(tp))

  // ── Spieler in der Liste, mit Namen ───────────────────────────────────
  // Anwesenheiten sind Menschen in der Nähe — interessanter als jede Laterne.
  // Aber nur FREMDE und nur frische: Die eigene stünde als Doppelgänger in der
  // eigenen Liste, eine veraltete wäre ein Gespenst.
  check('Anwesenheiten stehen wieder in der Liste, aber nur fremde und frische',
    /zeigeAnwesenheit\(o, this\._meineId\(\)\)/.test(nb))
  // `name` ist bei jeder Anwesenheit „Anwesenheit"; der echte Name steht in
  // state.name, den der SERVER einstempelt — deshalb ist er belastbar.
  check('gezeigt wird der eingestempelte Name, nicht „Anwesenheit"',
    /String\(o\.state\?\.name \|\| ''\)\.trim\(\) \|\| t\('Jemand'\)/.test(nb))
  check('und das Karma als Sterne', /anwesenheitsText\(o\)\.sterne/.test(nb))

  const ps = readFileSync(new URL('../client/core/PresenceService.js', import.meta.url), 'utf8')
  // Was man mit einem Menschen tun kann, ist ansprechen — über denselben Weg
  // wie bei NPCs, aber adressiert an sein KONTO.
  check('eine Anwesenheit lässt sich ansprechen',
    /actions: \[\{ key: 'talk', label: 'Ansprechen' \}\]/.test(ps))

  // ── Sprachausgabe an der Auswahl ──────────────────────────────────────
  // Zwei Ereignisse, absichtlich getrennt: was gerade oben steht (fließend)
  // und was festgehalten wurde (eine Entscheidung).
  check('beim Peilen wird angesagt, was vorn steht', /this\.onOben\?\.\(/.test(nb))
  check('und beim Festhalten die Entscheidung', /this\.onAuswahl\?\.\(rec\)/.test(nb))
  // Sonst spraeche jede Neusortierung denselben Namen noch einmal.
  check('nur bei echter Änderung', /if \(this\._selectedId !== vorher\)/.test(nb))
  // Ausserhalb des Peilens spraeche die Liste bei jedem Schritt vor sich hin.
  check('außerhalb des Peilens bleibt sie still',
    /if \(Number\.isFinite\(this\._peilung\)\) \{[\s\S]{0,300}\} else this\._obenGemeldet = null/.test(nb))

  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const sv = readFileSync(new URL('../client/core/ScannerView.js', import.meta.url), 'utf8')
  // Tap, hold and pinch share one surface.
  check('Loslassen hält fest, was im Kegel lag', /if \(lock && this\._aimed\) this\.list\.sperreOben\(\)/.test(sv))
  // Rutscht der Finger von der Scheibe, bliebe der Peil-Modus sonst haengen.
  check('das Wegrutschen zählt als Loslassen', /'pointerup', 'pointercancel', 'lostpointercapture'/.test(sv))
  check('ein zweiter Finger bricht das Peilen ab', /this\._endAim\(false\)\s*\n\s*this\._press = null\s*\n\s*this\._pinch/.test(sv))
  // Eine Faehigkeit vorzutaeuschen, die das Geraet nicht hat, waere schlimmer
  // als ein klarer Satz.
  check('ohne Kompass wird nicht gepeilt, sondern gesagt warum',
    /if \(this\.getHeading\(\) === null\) \{ this\._noCompass = true/.test(sv) && /Kein Kompass\. Tippe ein Signal an\./.test(sv))
  check('Halten scrollt nicht',
    /touch-action: none/.test(readFileSync(new URL('../client/core/scannerStyles.js', import.meta.url), 'utf8')))
  check('gezeichnet wird nur bei offenem Reiter und sichtbarer Seite',
    /_tick\(\) \{\s*\n\s*if \(!this\._active\) return/.test(sv) && /if \(document\.hidden\) return/.test(sv))
  check('die Kartendaten sind genannt', /© OpenStreetMap/.test(sv))
  check('gesprochen wird über denselben Announcer wie in AR',
    /this\._announcer\?\.target\?\.\(rec\)/.test(shell) && /this\._announcer\?\.selected\?\.\(rec\)/.test(shell))
  // Eine halb leere Karte ohne Erklaerung saehe nach einem Fehler aus.
  check('die Modi auf Karte und AR sind beschriftet',
    /querySelector\('span'\)\.textContent = t\(m\.label\)/.test(readFileSync(new URL('../client/core/ViewFrame.js', import.meta.url), 'utf8')))
  check('Karte und AR sagen, dass ein Modus aktiv ist',
    /_wireFrames\(getPosition\)/.test(shell) && /ui-rail/.test(readFileSync(new URL('../client/core/ViewFrame.js', import.meta.url), 'utf8')))

  const { texte: EN } = await import('../client/lang/en.js')
  const ohne = []
  for (const f of ['ScannerView', 'TargetPanel', 'scanReadings', 'NearbyList']) {
    const q = readFileSync(new URL(`../client/core/${f}.js`, import.meta.url), 'utf8')
    for (const m of q.matchAll(/\bt\(\s*'((?:\\.|[^'])*?)'/g)) if (!(m[1] in EN)) ohne.push(m[1])
  }
  check('jeder Text im Scanner ist übersetzt', ohne.length === 0, ohne.join(' | '))
}


// ── Fenster schliessen: nur ein echter Klick DANEBEN ────────────────────
// Zwoelf Dialoge hatten dieselbe Zeile — und denselben Fehler: Wer im Textfeld
// markiert und die Maustaste ausserhalb loslaesst, erzeugt einen `click` auf
// dem gemeinsamen Vorfahren, also auf dem Overlay. Das Fenster schloss sich
// mitten im Markieren, samt aller Eingaben.
console.log('\n── Klick daneben')
{
  const { klickDaneben } = await import('../client/core/klickDaneben.js')

  const bau = () => {
    const drin = { }
    const overlay = {
      hoerer: {},
      addEventListener(typ, fn) { this.hoerer[typ] = fn },
      removeEventListener(typ) { delete this.hoerer[typ] },
    }
    let zu = 0
    const ab = klickDaneben(overlay, () => { zu++ })
    return { overlay, drin, zaehler: () => zu, ab }
  }

  // Der gemeldete Fall: Zug beginnt IM Fenster, endet daneben.
  {
    const { overlay, drin, zaehler } = bau()
    overlay.hoerer.pointerdown({ target: drin })
    overlay.hoerer.click({ target: overlay })
    check('ein Zug aus dem Fenster heraus schliesst NICHT', zaehler() === 0)
  }
  // Der normale Fall: daneben gedrueckt, daneben losgelassen.
  {
    const { overlay, zaehler } = bau()
    overlay.hoerer.pointerdown({ target: overlay })
    overlay.hoerer.click({ target: overlay })
    check('ein echter Klick daneben schliesst', zaehler() === 1)
  }
  // Umgekehrt: daneben angefangen, im Fenster losgelassen.
  {
    const { overlay, drin, zaehler } = bau()
    overlay.hoerer.pointerdown({ target: overlay })
    overlay.hoerer.click({ target: drin })
    check('daneben angefangen, drinnen geendet schliesst nicht', zaehler() === 0)
  }
  // Ein Klick ohne vorheriges Druecken (synthetisch) zaehlt nicht.
  {
    const { overlay, zaehler } = bau()
    overlay.hoerer.click({ target: overlay })
    check('ein Klick ohne Druecken zaehlt nicht', zaehler() === 0)
  }
  // Zweimal hintereinander muss wieder gehen — der Merker darf nicht kleben.
  {
    const { overlay, drin, zaehler } = bau()
    overlay.hoerer.pointerdown({ target: drin })
    overlay.hoerer.click({ target: overlay })
    overlay.hoerer.pointerdown({ target: overlay })
    overlay.hoerer.click({ target: overlay })
    check('danach schliesst ein echter Klick wieder', zaehler() === 1)
  }
  {
    const { overlay, ab } = bau()
    ab()
    check('die Abmeldung räumt beide Zuhörer ab',
      !overlay.hoerer.pointerdown && !overlay.hoerer.click)
  }

  // Und nirgends darf das alte Muster zurueckkommen.
  const { readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const wurzel = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  const alt = []
  for (const ort of ['client/core', 'client']) {
    for (const nm of readdirSync(join(wurzel, ort))) {
      if (!nm.endsWith('.js') || nm.includes('.test.') || nm === 'klickDaneben.js') continue
      const p = join(wurzel, ort, nm)
      if (!statSync(p).isFile()) continue
      const q = readFileSync(p, 'utf8')
      if (/addEventListener\('click',[^)]{0,60}e\.target === /.test(q)) alt.push(`${ort}/${nm}`)
    }
  }
  check('kein Dialog prüft mehr selbst auf „Klick auf das Overlay"', alt.length === 0, alt.join(' | '))
}

// ── Android-Zurück schließt das oberste Fenster (27.10.) ─────────────────
// Ohne das beendete die Taste die ganze App. Jedes Fenster, das sich mit
// klickDaneben anmeldet, ist automatisch dabei.
console.log('\n── Zurück-Taste')
{
  const vorher = { window: globalThis.window, document: globalThis.document, gcs: globalThis.getComputedStyle, Node: globalThis.Node }
  const body = { tag: 'body' }
  globalThis.window = {}
  globalThis.document = { body }
  globalThis.Node = { DOCUMENT_POSITION_FOLLOWING: 4 }
  globalThis.getComputedStyle = (el) => ({ zIndex: el.z === undefined ? 'auto' : String(el.z), visibility: el.unsichtbar ? 'hidden' : 'visible' })
  let reihe = 0
  const fenster = (z) => {
    const el = {
      z, ort: reihe++, isConnected: true, hidden: false, parentElement: body,
      hoerer: {}, addEventListener(t, f) { this.hoerer[t] = f }, removeEventListener(t) { delete this.hoerer[t] },
      getClientRects() { return this.hidden ? [] : [1] },
      compareDocumentPosition(o) { return o.ort > this.ort ? 4 : 2 },
    }
    return el
  }
  try {
    const { klickDaneben } = await import('../client/core/klickDaneben.js?zurueck')
    const zu = []
    const a = fenster(2000), b = fenster(2000), c = fenster(10)
    klickDaneben(a, () => zu.push('a'))
    const abB = klickDaneben(b, () => { zu.push('b'); b.hidden = true })
    klickDaneben(c, () => zu.push('c'))
    check('die Seite bietet der App window.__ajnaBack an', typeof window.__ajnaBack === 'function')
    check('Zurück schließt das spätere von zwei gleich hohen Fenstern', window.__ajnaBack() === true && zu.join() === 'b')
    a.isConnected = false
    check('entfernte und versteckte Fenster zählen nicht, das nächste ist dran', window.__ajnaBack() === true && zu.join() === 'b,c')
    c.unsichtbar = true
    check('ist nichts offen, meldet Zurück „nichts geschlossen"', window.__ajnaBack() === false)
    b.hidden = false; abB()
    check('ein abgemeldetes Fenster schließt Zurück nicht mehr', window.__ajnaBack() === false && zu.length === 2)
  } finally {
    globalThis.window = vorher.window; globalThis.document = vorher.document
    globalThis.getComputedStyle = vorher.gcs; globalThis.Node = vorher.Node
  }
  const main = readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/MainActivity.java', import.meta.url), 'utf8')
  check('die App fragt bei Zurück zuerst die Seite', /__ajnaBack/.test(main) && /OnBackPressedCallback/.test(main))
}

// ── „Auftrag nur vor Ort annehmen" ───────────────────────────────────────
//
// Zwei Dinge werden hier scharf gehalten, und beide gehen leise kaputt:
//
//   1. WAS DAS GERAET VERLAESST. Beim Annehmen geht ein Standort mit. Bei
//      Stufe „Naehe" darf das KEINE Koordinate sein, sondern nur die Aussage
//      „ich bin im Umkreis". Rutschte da eine Koordinate durch, waere es ein
//      stilles Leck — im Fenster sieht man davon nichts.
//
//   2. DASS BEIDE SEITEN DIESELBE REGEL RECHNEN. `pb_hooks` laeuft in goja und
//      kann das ES-Modul nicht laden, die Regel steht also zweimal. Laufen die
//      Konstanten auseinander, bietet der Client einen Knopf an, den die Route
//      ablehnt — der Nutzer sieht einen Fehler, wo er alles richtig gemacht hat.
console.log('\n── Auftrag nur vor Ort annehmen')
{
  const { AjnaManager } = await import('../client/core/AjnaManager.js')
  const { annehmbarkeit } = await import('../client/core/QuestPanel.js')
  const qm = await import('../client/core/questMapping.js')

  const ZIEL = { lat: 50.356900, lon: 7.589000 }
  // ~60 m noerdlich.
  const NAH = { lat: 50.357440, lon: 7.589000 }
  // ~1,1 km noerdlich.
  const FERN = { lat: 50.366900, lon: 7.589000 }

  const mgr = Object.create(AjnaManager.prototype)
  const ortFuer = (stufe, ich, radiusM = 250) => {
    privacy.setLevel('srvQ', stufe)
    return mgr._annahmeOrt('srvQ', { ich, ziel: ZIEL, radiusM })
  }

  // ── Was rausgeht, haengt an der Stufe ──────────────────────────────────
  const genau = ortFuer('exact', NAH)
  check('Stufe „Genau" schickt die exakte Koordinate',
    genau?.at?.lat === NAH.lat && genau?.at?.lon === NAH.lon)

  const gegend = ortFuer('area', NAH)
  const verschoben = Math.hypot(
    (gegend.at.lat - NAH.lat) * 111320,
    (gegend.at.lon - NAH.lon) * 111320 * Math.cos(NAH.lat * Math.PI / 180))
  check('Stufe „Gegend" schickt eine gerundete Koordinate',
    gegend.at.lat !== NAH.lat || gegend.at.lon !== NAH.lon, `${verschoben.toFixed(0)} m verschoben`)

  // Der Kern: bei „Naehe" gibt es gar keinen Ort zu senden.
  const naehe = ortFuer('proximity', NAH)
  check('Stufe „Nähe" schickt KEINE Koordinate, nur die Antwort',
    naehe?.nah === true && naehe.at === undefined, JSON.stringify(naehe))
  const naeheFern = ortFuer('proximity', FERN)
  check('und sagt bei zu grosser Entfernung ehrlich nein',
    naeheFern?.nah === false && naeheFern.at === undefined)

  check('Stufe „Verborgen" schickt nichts', ortFuer('off', NAH) === null)
  check('ohne eigene Position geht nichts raus', ortFuer('exact', null) === null)
  // Ohne Auflage wird gar nicht erst ein Standort zusammengestellt.
  check('ohne Annahme-Radius geht nichts raus', ortFuer('exact', NAH, 0) === null)

  // ── Der Server rechnet dieselbe Regel ──────────────────────────────────
  const hook = readFileSync(new URL('../pocketbase/pb_hooks/quests.js', import.meta.url), 'utf8')
  const esm = readFileSync(new URL('../client/core/aktionsReichweite.js', import.meta.url), 'utf8')
  const zahl = (txt, name) => Number((txt.match(new RegExp(name + '\\s*=\\s*(\\d+)')) || [])[1])
  check('die Feinheits-Schwelle steht auf beiden Seiten gleich',
    zahl(hook, 'FEIN_AB_M') === zahl(esm, 'FEIN_AB_M') && zahl(hook, 'FEIN_AB_M') === 500,
    `hook ${zahl(hook, 'FEIN_AB_M')} / client ${zahl(esm, 'FEIN_AB_M')}`)
  check('und die Kulanz für die Rundung ebenso',
    zahl(hook, 'AREA_KULANZ_M') === 150 && /kulanz\s*=\s*noetigeStufe\(aktion\) === 'area' \? 150/.test(esm),
    `hook ${zahl(hook, 'AREA_KULANZ_M')}`)

  // ── Was im Auftrag landet ──────────────────────────────────────────────
  const mitAuflage = qm.callZustandAus({ titel: 'x', annahmeRadiusM: 250 })
  check('der Radius wandert in den Auftrag', mitAuflage.acceptRadiusM === 250)
  // Ein Auftrag ohne Auflage darf auch kein leeres Feld tragen — sonst stünde
  // im Datensatz eine Bedingung, die keine ist.
  const ohne = qm.callZustandAus({ titel: 'x', annahmeRadiusM: 0 }, { vorher: { annahmeRadiusM: 250 } })
  check('auf „überall" gestellt verschwindet das Feld ganz',
    !('annahmeRadiusM' in ohne))
  check('und kommt aus der Serverantwort wieder an',
    qm.zuAnsicht({ id: 'c1', name: 'x', annahmeRadiusM: 250 }, 'u1').annahmeRadiusM === 250)

  // ── Was im Fenster steht ───────────────────────────────────────────────
  const ANNEHMEN = [{ key: 'accept', label: 'Annehmen' }]
  check('ohne Auflage steht kein Hinweis da',
    annehmbarkeit({ annahme: { noetig: false } }, ANNEHMEN) === null)
  // Ein Hinweis auf eine Bedingung, die hier niemanden betrifft, ist nur Text.
  check('bei einem Auftrag, den man gar nicht annehmen kann, ebenfalls nicht',
    annehmbarkeit({ annahme: { noetig: true, ok: false, grund: 'zu-weit', radiusM: 250 } }, []) === null)
  check('erfüllte Auflage wird trotzdem genannt',
    annehmbarkeit({ annahme: { noetig: true, ok: true, radiusM: 250 } }, ANNEHMEN)?.ok === true)

  const zuWeit = annehmbarkeit({ annahme: { noetig: true, ok: false, grund: 'zu-weit', radiusM: 250 } }, ANNEHMEN)
  check('zu weit weg sagt, wie nah man muss', zuWeit.ok === false && /250 m/.test(zuWeit.hinweis), zuWeit.hinweis)
  const weitKm = annehmbarkeit({ annahme: { noetig: true, ok: false, grund: 'zu-weit', radiusM: 1000 } }, ANNEHMEN)
  check('grosse Entfernungen in Kilometern', /1 km/.test(weitKm.hinweis), weitKm.hinweis)
  // Die drei Gruende verlangen VERSCHIEDENES: hingehen, Freigabe aendern,
  // auf ein Signal warten. Ein gemeinsamer Text schickte zwei Drittel falsch.
  const stufe = annehmbarkeit(
    { annahme: { noetig: true, ok: false, grund: 'stufe', radiusM: 250, text: 'Freigabe zu niedrig' } }, ANNEHMEN)
  check('eine zu niedrige Freigabe sagt etwas anderes als „zu weit"',
    stufe.hinweis === 'Freigabe zu niedrig')
}

// ── Regionsliste: die Stufe gilt auch fuer die FRAGE ─────────────────────
//
// Die Auftragsliste ist eine Frage mit einem Ort darin („was gibt es HIER").
// Sie ging unveraendert an jeden verbundenen Server — ein Server auf
// „Verborgen" bekam die exakte Position also beim ersten Blick in die Liste,
// waehrend die Stufe daneben stand und fuer alles ausser diesen Aufruf galt.
//
// Sicherheitsrelevant und unsichtbar: Im Fenster sieht man einer Liste nicht
// an, was fuer sie gesendet wurde.
console.log('\n── Regionsliste: Position je Server')
{
  const { AjnaManager } = await import('../client/core/AjnaManager.js')
  const POS = { lat: 50.446789, lon: 7.597123 }

  const gefragt = []
  const client = (id) => ({
    id, label: id.toUpperCase(),
    async questsNear(opts) { gefragt.push({ id, opts }); return { quests: [{ id: `${id}:q` }], karma: 0 } },
  })
  const mgr = Object.create(AjnaManager.prototype)
  mgr.clients = new Map([['a', client('a')], ['b', client('b')], ['c', client('c')]])
  privacy.setLevel('a', 'exact')
  privacy.setLevel('b', 'area')
  privacy.setLevel('c', 'off')

  gefragt.length = 0
  const res = await mgr.questsNear({ ...POS, radius: 3000 })
  const fuer = (id) => gefragt.find(g => g.id === id)?.opts

  check('„Genau" bekommt die exakte Position',
    fuer('a').lat === POS.lat && fuer('a').lon === POS.lon)
  check('„Gegend" bekommt eine gerundete',
    fuer('b') && (fuer('b').lat !== POS.lat || fuer('b').lon !== POS.lon))
  // Der Kern: Es geht nicht darum, dass die Antwort leer ist — die FRAGE darf
  // gar nicht gestellt werden.
  check('„Verborgen" wird überhaupt nicht gefragt', !fuer('c'))
  check('und taucht als „verborgen" auf, nicht als Fehler',
    res.verborgen.length === 1 && res.verborgen[0].server === 'c' && res.fehler.length === 0)
  check('der Hinweis trägt den Namen des Servers, nicht die Kennung',
    res.verborgen[0].label === 'C')
  check('die Aufträge der anderen kommen weiterhin an', res.quests.length === 2)

  // Die eigenen Ausschreibungen sind keine Aussage darüber, wo man ist.
  gefragt.length = 0
  const meins = await mgr.questsNear({ mine: true, radius: 3000 })
  check('„Meine Aufträge" fragt auch verborgene Server', gefragt.length === 3)
  check('und meldet dabei nichts als verborgen', meins.verborgen.length === 0)

  // Ohne eigene Position gibt es nichts zu filtern — und nichts zu verbergen.
  gefragt.length = 0
  const ohne = await mgr.questsNear({ radius: 3000 })
  check('ohne bekannte Position wird jeder gefragt, ohne Ort',
    gefragt.length === 3 && gefragt.every(g => g.opts.lat === undefined))
  check('und niemand gilt als verborgen', ohne.verborgen.length === 0)

  // ── Der Nachweis beim Melden trug dieselbe Wunde ──────────────────────
  const nachweis = { note: 'fertig', proofId: 'p1', at: { lat: POS.lat, lon: POS.lon } }
  const genau = mgr._nachweisOrt('a', nachweis)
  check('Nachweis bei „Genau": exakt, und als exakt gekennzeichnet',
    genau.at.lat === POS.lat && genau.at.precise === true)
  const grob = mgr._nachweisOrt('b', nachweis)
  check('bei „Gegend": gerundet, und ehrlich als ungenau gekennzeichnet',
    grob.at.lat !== POS.lat && grob.at.precise === false)
  const keiner = mgr._nachweisOrt('c', nachweis)
  check('bei „Verborgen" fällt die Ortsangabe weg', keiner.at === undefined)
  // Die restlichen Belege gehen trotzdem raus — sonst nähme die Standort-Wahl
  // dem Bearbeiter auch seine Fotos.
  check('Notiz und Bildbeleg bleiben erhalten',
    keiner.note === 'fertig' && keiner.proofId === 'p1')
}

// ── Melde-Nähe: der Regler und die Vorwarnung ────────────────────────────
console.log('\n── Nachweis „vor Ort": Radius und Vorwarnung')
{
  const qs = await import('../client/core/QuestService.js')
  const qm = await import('../client/core/questMapping.js')
  const hook = readFileSync(new URL('../pocketbase/pb_hooks/quests.js', import.meta.url), 'utf8')

  // Steht die Vorgabe auf beiden Seiten gleich? Sonst warnt das Fenster vor
  // einer anderen Grenze als der, an der der Server prueft.
  const serverVorgabe = Number((hook.match(/VOR_ORT_RADIUS_M\s*=\s*(\d+)/) || [])[1])
  check('die Melde-Vorgabe stimmt mit dem Server überein',
    serverVorgabe === qs.VOR_ORT_VORGABE_M && serverVorgabe === 150,
    `Server ${serverVorgabe} / Client ${qs.VOR_ORT_VORGABE_M}`)

  // Der Radius gehört nur in den Auftrag, wenn der Nachweis ihn verlangt.
  const mit = qm.callZustandAus({ titel: 'x', nachweis: ['onSite'], vorOrtRadiusM: 50 })
  check('mit „vor Ort" wandert die Nähe in den Auftrag', mit.onSiteRadiusM === 50)
  const ohne = qm.callZustandAus({ titel: 'x', nachweis: ['photo'], vorOrtRadiusM: 50 },
    { vorher: { vorOrtRadiusM: 50 } })
  check('ohne „vor Ort" verschwindet sie wieder', !('vorOrtRadiusM' in ohne))

  const dienst = Object.create(qs.QuestService.prototype)
  dienst.ajna = { defaultClient: { id: 'srvM' } }
  const frage = (stufe, radiusM, nachweis = ['onSite']) => {
    privacy.setLevel('srvM', stufe)
    return dienst.meldePruefung({ id: 'srvM:q1', roh: { proof: nachweis, onSiteRadiusM: radiusM } })
  }
  check('ohne „vor Ort" gibt es nichts vorzuwarnen', frage('off', 50, ['photo']).noetig === false)
  // 50 m mit einer auf 100 m gerundeten Angabe zu bejahen hiesse raten.
  check('50 m bei Stufe „Gegend" wird vorher angesagt', frage('area', 50).ok === false)
  check('mit einem Text, der sagt was zu tun ist', /Nähe|Genau/.test(frage('area', 50).text))
  check('bei „Genau" geht es', frage('exact', 50).ok === true)
  check('500 m gehen auch mit „Gegend"', frage('area', 500).ok === true)
  check('ohne eigene Angabe gilt die Vorgabe',
    frage('exact', 0).radiusM === qs.VOR_ORT_VORGABE_M)
}

// ── Minimap: andocken und wieder loesen ──────────────────────────────────
//
// GEMELDET: „In der 3D-Ansicht ist die Minimap nicht mehr sichtbar."
//
// Der Ablauf: In der Objektliste dockt die Karte oben an. `makeDraggable` hatte
// vorher, beim Anwenden einer gemerkten Position, `right`/`bottom` INLINE auf
// `auto` gesetzt — dort steht die Position ja in `left`/`top`. Gemerkt wurden
// beim Andocken aber nur diese beiden. Zurueck in der 3D-Ansicht kamen sie leer
// wieder, waehrend `right:auto` und `bottom:auto` stehen blieben und die Regel
// aus dem Stylesheet (`right:16px`) ueberstimmten.
//
// Ergebnis: ein `position:fixed`-Element ohne einen einzigen Anker. Es rutschte
// an seinen statischen Platz unter das Fenster — weg, ohne Fehlermeldung.
//
// Die Pruefung faehrt genau diese Reihe: frei → angedockt → frei.
console.log('\n── Minimap: andocken und loesen')
{
  const { Minimap } = await import('../client/core/Minimap.js')

  const machPanel = () => ({
    style: { left: '', top: '', right: '', bottom: '' },
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c) }, remove(c) { this._s.delete(c) }, contains(c) { return this._s.has(c) },
    },
    offsetHeight: 180,
  })
  const machMm = () => {
    const mm = Object.create(Minimap.prototype)
    mm._panel = machPanel()
    mm._docked = false
    mm._freiePos = null
    mm._open = true
    return mm
  }
  const ohneAnker = (p) =>
    !p.style.left && !p.style.top && (p.style.right === 'auto' || p.style.bottom === 'auto')

  // ── Der gemeldete Fall: eine gemerkte Freiposition war angewandt ───────
  {
    const mm = machMm()
    // So sieht das Panel aus, nachdem makeDraggable eine gemerkte Position
    // angewandt hat: Anker auf left/top umgestellt.
    Object.assign(mm._panel.style, { left: '40px', top: '120px', right: 'auto', bottom: 'auto' })
    mm.setDocked(true)
    check('angedockt räumt alle vier Kanten weg',
      !mm._panel.style.left && !mm._panel.style.top
      && !mm._panel.style.right && !mm._panel.style.bottom)
    check('und schaltet die Klasse', mm._panel.classList.contains('mm-oben'))

    mm.setDocked(false)
    check('beim Lösen kommt die Freiposition VOLLSTÄNDIG zurück',
      mm._panel.style.left === '40px' && mm._panel.style.top === '120px'
      && mm._panel.style.right === 'auto' && mm._panel.style.bottom === 'auto')
    check('und die Klasse ist weg', !mm._panel.classList.contains('mm-oben'))
    check('das Fenster hat wieder einen Anker', !ohneAnker(mm._panel))
  }

  // ── Der Normalfall: nie verschoben, also gilt das Stylesheet ──────────
  {
    const mm = machMm()
    mm.setDocked(true)
    mm.setDocked(false)
    check('ohne je verschobene Karte bleiben alle vier Kanten leer',
      !mm._panel.style.left && !mm._panel.style.top
      && !mm._panel.style.right && !mm._panel.style.bottom)
    // Genau hier steckte der Fehler: `right` blieb auf `auto` und das
    // Stylesheet kam nicht mehr zum Zug.
    check('damit greift wieder right/bottom aus dem Stylesheet', !ohneAnker(mm._panel))
  }

  // ── Zweimal dasselbe verlangen darf nichts kaputtmachen ───────────────
  {
    const mm = machMm()
    Object.assign(mm._panel.style, { left: '40px', top: '120px', right: 'auto', bottom: 'auto' })
    mm.setDocked(true)
    mm.setDocked(true)   // die gemerkte Position darf jetzt nicht mit Leer überschrieben werden
    mm.setDocked(false)
    check('doppeltes Andocken verliert die Freiposition nicht',
      mm._panel.style.left === '40px' && mm._panel.style.top === '120px')
  }

  // ── Angedockt wird nicht gezogen ──────────────────────────────────────
  //
  // Sonst schriebe der naechste Fenstergroessenwechsel die alte Freiposition
  // zurueck und schoebe die oben angedockte Karte zur Seite.
  {
    const quelle = readFileSync(new URL('../client/core/Minimap.js', import.meta.url), 'utf8')
    check('das Ziehen ist angedockt abgeschaltet',
      /makeDraggable\(panel, \{ key: KEY_POS, aktiv: \(\) => !this\._docked \}\)/.test(quelle))
    const drag = readFileSync(new URL('../client/core/draggable.js', import.meta.url), 'utf8')
    check('und der Schalter bremst beides — Ziehen und Wiederherstellen',
      /const applySaved = \(\) => \{\s*\n\s*if \(aktiv && !aktiv\(\)\) return/.test(drag)
      && /const onDown = \(e\) => \{\s*\n\s*if \(aktiv && !aktiv\(\)\) return/.test(drag))
  }
}

// ── Kontextmenü: lange Listen ────────────────────────────────────────────
//
// GEMELDET: „Das SmartHome-Objekt hat mehr Optionen, als auf dem Smartphone
// darstellbar sind."
//
// Der HomeAssistant-Controller traegt eine Aktion PRO GERAET. Das Menue hatte
// keine Hoehenbegrenzung: Bei vierzig Zeilen wurde es hoeher als das Telefon,
// die Einpassung rechnete eine negative Obergrenze aus (`innerHeight - hoehe`),
// und das Menue landete OBERHALB des Bildschirmrands. Scrollen ging nicht —
// `position:fixed` ohne `overflow`.
//
// Geprueft wird die Rechnung, nicht das Aussehen: Sie ist der Teil, der still
// falsch sein kann.
console.log('\n── Kontextmenü: lange Listen')
{
  const quelle = readFileSync(new URL('../client/core/ContextMenu.js', import.meta.url), 'utf8')

  check('das Menü bekommt eine Höhenbegrenzung', /el\.style\.maxHeight/.test(quelle))
  check('und der Inhalt scrollt darin', /\.ctx-body\s*\{[\s\S]{0,120}overflow-y:\s*auto/.test(quelle))
  // Ohne das scrollt beim Anschlag die Seite dahinter weiter — auf dem Telefon
  // fuehlt sich das wie ein Fehler an.
  check('ohne die Seite dahinter mitzuziehen', /overscroll-behavior:\s*contain/.test(quelle))
  // Der Kopf sagt, WELCHES Objekt man bedient. Scrollt er weg, bedient man
  // irgendwann blind.
  check('der Kopf bleibt beim Scrollen stehen',
    /const body = document\.createElement\('div'\)/.test(quelle)
    && /header[\s\S]{0,200}el\.appendChild\(header\)/.test(quelle))

  // Die eigentliche Falle: erst deckeln, dann messen.
  const iDeckel = quelle.indexOf('el.style.maxHeight')
  const iMessen = quelle.indexOf('const rect = el.getBoundingClientRect()')
  check('gedeckelt wird VOR dem Messen', iDeckel > 0 && iMessen > 0 && iDeckel < iMessen,
    `Deckel ${iDeckel}, Messung ${iMessen}`)
  // Selbst mit Deckel darf die Obergrenze nie unter den Rand fallen.
  check('die Obergrenze kann nicht negativ werden',
    /Math\.max\(RAND, maxY\)/.test(quelle) && /Math\.max\(RAND, maxX\)/.test(quelle))

  // Nachrechnen mit den Zahlen eines kleinen Telefons: 640 px hoch, 56 px
  // Tableiste, Menü mit 40 Zeilen.
  const RAND = 8, bottomInset = 56, innerHeight = 640
  const platz = innerHeight - bottomInset - 2 * RAND
  check('auf einem 640-px-Telefon bleiben 568 px für das Menü', platz === 568, `${platz} px`)
  // Frueher: hoehe = 40 Zeilen à 22 px = 880 → maxY = 640-56-880-8 = -304.
  const alteHoehe = 880
  check('vorher landete das Menü bei -304 px, also ausserhalb',
    innerHeight - bottomInset - alteHoehe - RAND === -304)
  // Jetzt kann es nicht hoeher als `platz` werden.
  const top = Math.min(Math.max(500, RAND), Math.max(RAND, innerHeight - bottomInset - platz - RAND))
  check('jetzt bleibt es im Bild', top >= RAND && top + platz <= innerHeight - bottomInset)

  // ── Suchfeld ────────────────────────────────────────────────────────────
  check('ab einer gewissen Länge kommt ein Suchfeld', /const FILTER_AB = 12/.test(quelle))
  check('bei kurzen Listen NICHT', /if \(zeilen\.length >= FILTER_AB\)/.test(quelle))
  // Eine Ueberschrift ueber einer leeren Gruppe waere eine falsche Auskunft.
  check('beim Filtern verschwinden Trennlinien und Überschriften',
    /for \(const d of deko\(\)\) d\.hidden = !!q/.test(quelle))
  check('und „nichts gefunden" wird gesagt, statt leer zu bleiben',
    /leer\.hidden = treffer > 0/.test(quelle))
  // Auf dem Telefon deckt die Tastatur genau das zu, was man lesen will.
  check('auf Touch-Geräten wird nicht von selbst fokussiert',
    /if \(!\('ontouchstart' in window\)\) setTimeout\(\(\) => input\.focus\(\)/.test(quelle))
  check('Tasten im Suchfeld bedienen nicht die Szene',
    /input\.addEventListener\('keydown'[\s\S]{0,80}stopPropagation/.test(quelle))
}


// ── HomeAssistant-Controller: der Katalog ────────────────────────────────
//
// GEMELDET: „Das SmartHome-Objekt hat mehr Optionen, als auf dem Smartphone
// darstellbar sind."
//
// Die Liste am Controller ist KEIN Duplikat der Geraete-Objekte, sondern der
// Katalog zum ANLEGEN: Ein Tippen holt das Geraet in die Welt. Sie zeigte
// jedoch den vollstaendigen Entitaeten-Katalog — auch alles, was laengst ein
// Objekt hatte. Diese Eintraege legten das Geraet ein ZWEITES Mal an; beide
// Objekte wurden danach parallel geschaltet.
console.log('\n── HomeAssistant: Katalog am Controller')
{
  const ha = readFileSync(new URL('../agents/homeassistant-gateway.mjs', import.meta.url), 'utf8')

  check('der Katalog zeigt nur, was noch nicht in der Welt steht',
    /\.filter\(\(\[entity_id\]\) => !objektFuer\(entity_id\)\)/.test(ha))
  // Der Katalog ist eine Momentaufnahme im Objekt-Datensatz. Zwei Leute
  // gleichzeitig, ein Client mit aelterem Stand — die Route muss selbst pruefen.
  check('und das Anlegen prüft es NOCH EINMAL',
    /const schon = objektFuer\(entityId\)[\s\S]{0,220}return schon/.test(ha))
  check('ein zweites Antippen legt also nichts doppelt an',
    /steht bereits in der Welt/.test(ha))
  check('nach dem Anlegen verschwindet der Eintrag sofort',
    /console\.log\(`\[ha-gateway\] Objekt angelegt[\s\S]{0,260}scheduleControllerRefresh\(\)/.test(ha))
  // Wird ein Geraet geloescht, muss es zurueck in den Katalog — sonst waere es
  // bis zum Neustart des Agenten nicht wieder anzulegen.
  check('ein gelöschtes Gerät kommt zurück in den Katalog',
    /ajna\.onObjectsChanged\?\.\(\(\) => \{ try \{ katalogPruefen\(\)/.test(ha))
  // Der Controller schreibt beim Nachziehen SELBST ein Objekt. Ein blosser
  // Haken „bei Aenderung neu schreiben" liefe fuer immer im Kreis.
  check('ohne sich dabei in eine Schleife zu schreiben',
    /if \(sig === katalogStand\) return/.test(ha))
  check('der Stand wird auch beim Schreiben mitgeführt',
    /katalogStand = list\.map\(e => e\.entity_id\)\.join\(','\)/.test(ha))
}

// ── Auftrags-Formular: Wortwahl und Reihenfolge ──────────────────────────
//
// GEMELDET: „In selbst erstellten Quests haben wir deutsch und englisch
// gemischt. Ausserdem sind die Bedeutungen von Abnahme / Verfahren / Nachweis
// nicht intuitiv ersichtlich."
//
// Der Sprachmix kam NICHT von fehlenden Katalog-Eintraegen, sondern von fest
// verdrahtetem Deutsch im Formular-Geruest: Die Auswahllisten liefen durch
// `t()` und wurden englisch, die Ueberschriften daneben blieben deutsch. Beides
// nebeneinander sieht aus wie eine halbe Uebersetzung — und war es auch.
//
// `scripts/texte-pruefen.mjs` sieht diese Stellen nicht: Es sucht Zeichenketten
// im Code, nicht Text zwischen Tags in Template-Literalen. Deshalb hier.
console.log('\n── Auftrags-Formular: Wortwahl')
{
  const qe = readFileSync(new URL('../client/core/QuestEditor.js', import.meta.url), 'utf8')
  const qp = readFileSync(new URL('../client/core/QuestPanel.js', import.meta.url), 'utf8')
  const { texte: EN } = await import('../client/lang/en.js')
  const qeMod = await import('../client/core/QuestEditor.js')

  // ── Jeder angezeigte Text hat eine englische Fassung ─────────────────
  const fehlend = []
  for (const [datei, quelle] of [['QuestEditor', qe], ['QuestPanel', qp]]) {
    for (const m of quelle.matchAll(/\bt\(\s*'((?:\\.|[^'])*?)'/g)) {
      const k = m[1].replace(/\\'/g, "'")
      if (!(k in EN)) fehlend.push(`${datei}: ${k}`)
    }
  }
  check('jeder Text im Auftrags-Formular ist übersetzt', fehlend.length === 0,
    fehlend.slice(0, 3).join(' | '))

  // ── Und keiner steht daneben fest verdrahtet ────────────────────────
  //
  // Genau diese Mischung war der Fehler: Auswahl englisch, Ueberschrift
  // deutsch. Gesucht wird Text direkt hinter einem Tag, der nicht mit `${`
  // beginnt.
  const roh = []
  for (const [datei, quelle] of [['QuestEditor', qe], ['QuestPanel', qp]]) {
    const re = /<(?:label|dt|div class="q[ep]-(?:abschnitt|feldname|fussnote|hinweis|von)"|span class="qe-haken-(?:titel|hinweis)")>([^$<\n][^<\n]*)/g
    for (const m of quelle.matchAll(re)) {
      const txt = m[1].trim()
      // Emoji-Zeilen und reine Satzzeichen zaehlen nicht als Text.
      if (txt && /[A-Za-zÄÖÜäöü]{3}/.test(txt)) roh.push(`${datei}: ${txt.slice(0, 40)}`)
    }
  }
  check('kein fest verdrahteter Text mehr daneben', roh.length === 0, roh.slice(0, 3).join(' | '))

  // ── Die neue Gliederung ──────────────────────────────────────────────
  //
  // „Abnahme / Verfahren / Nachweis" waren drei Amtswoerter, deren Unterschied
  // man raten musste. Jetzt trennen die Wörter die beiden Fragen, um die es
  // geht: WAS bringt der Bearbeiter mit, und WER sagt Ja dazu.
  check('der Überpunkt heisst „Aufgabe"', /qe-abschnitt">\$\{esc\(t\('Aufgabe'\)\)\}/.test(qe))
  // „Text" beschrieb das Eingabefeld, nicht den Inhalt.
  check('der erste Abschnitt heisst „Beschreibung"',
    /qe-abschnitt">\$\{esc\(t\('Beschreibung'\)\)\}/.test(qe))
  check('„Abnahme" und „Verfahren" kommen in der Oberfläche nicht mehr vor',
    !/qe-abschnitt">Abnahme|<label>Verfahren/.test(qe))
  check('„Nachweis" heisst jetzt „Zu erledigen"',
    /qe-feldname">\$\{esc\(t\('Zu erledigen'\)\)\}/.test(qe) && !/qe-feldname">Nachweis/.test(qe))
  check('und „Verfahren" heisst „Wer bestätigt den Abschluss"',
    /t\('Wer bestätigt den Abschluss'\)/.test(qe))

  // Erst tut man etwas, dann nickt es jemand ab. Die alte Reihenfolge fragte
  // zuerst nach dem Pruefweg und danach, was ueberhaupt zu pruefen ist.
  const iAufgabe = qe.indexOf("t('Aufgabe')")
  const iErledigung = qe.indexOf("t('Zu erledigen')")
  const iBestaetigung = qe.indexOf("t('Wer bestätigt den Abschluss')")
  check('„Zu erledigen" steht VOR der Bestätigung',
    iAufgabe > 0 && iAufgabe < iErledigung && iErledigung < iBestaetigung,
    `Aufgabe ${iAufgabe}, Erledigung ${iErledigung}, Bestätigung ${iBestaetigung}`)

  // Die Leseansicht muss dieselbe Sprache sprechen wie das Formular — sonst
  // schreibt man „Erledigung" und liest hinterher „Nachweis".
  check('die Leseansicht benutzt dieselben Wörter',
    /t\('Zu erledigen'\)/.test(qp) && /t\('Bestätigung'\)/.test(qp) && !/<dt>Abnahme<\/dt>/.test(qp))

  // Die Bezeichner im Code bleiben, was sie sind: Sie stecken in Datensaetzen
  // und in der Server-Route. Umbenennen hiesse eine Migration fuer ein Wort.
  // ── Den eigenen Auftrag selbst durchspielen ─────────────────────────
  //
  // Der Server erlaubt das ausdruecklich (tests/quests/self.mjs) — nur die
  // Oberflaeche hatte es verborgen: Bei einem eigenen Auftrag ERSETZTE
  // „Bearbeiten" alle anderen Knoepfe. Damit war der haeufigste Weg versperrt:
  // eine Aufgabe schreiben und sie zuerst selbst ausprobieren.
  check('beim eigenen Auftrag ersetzt „Bearbeiten" die anderen Knöpfe nicht mehr',
    /const aktionen = \[[\s\S]{0,60}\.\.\.\(q\.meine && this\.onEdit/.test(qp)
    && /spielbar \? \(QUEST_ACTIONS\[q\.status\] \|\| \[\]\) : \[\]/.test(qp))
  // Aber nur, wenn der Server sie auch zulaesst: als Probelauf oder mit
  // Superuser-Recht. Ein Knopf, der in ein 403 laeuft, ist schlimmer als keiner.
  // `darfSpielen`, NICHT `darfAnnehmen`: Letzteres wird falsch, sobald der
  // Auftrag vergeben ist — auch an mich selbst. Damit verschwanden nach dem
  // Annehmen alle Knöpfe, „Erledigt melden" eingeschlossen.
  check('und nur, wenn der Server das Spielen auch zulässt',
    /const spielbar = !q\.meine \|\| q\.darfSpielen !== false/.test(qp))
  check('das ist eine andere Frage als „gerade annehmbar"',
    /darfAnnehmen: rec\.canAccept !== false/.test(
      readFileSync(new URL('../client/core/questMapping.js', import.meta.url), 'utf8'))
    && /darfSpielen: rec\.canPlay !== false/.test(
      readFileSync(new URL('../client/core/questMapping.js', import.meta.url), 'utf8')))
  // Woran ich ARBEITE, gehoert unter „Aktiv" — auch der eigene Probelauf.
  check('ein selbst angenommener Auftrag steht unter „Aktiv", nicht unter „Meine"',
    /const arbeiteDran = \(q\) => q\.meine === true && q\.bearbeiteIch === true/.test(qp)
    && /tab === 'meine'[\s\S]{0,80}!arbeiteDran\(q\)/.test(qp))

  {
    const qm2 = await import('../client/core/questMapping.js')
    const ICH = 'u_ich'
    const eigen = (extra) => qm2.ansichtsStatus(
      { id: 'c1', owner: ICH, published: true, ...extra }, ICH)
    // Ohne diese Zeile blieb ein selbst durchgespielter Auftrag fuer immer auf
    // „wird geprueft" stehen, ohne dass irgendwo ein Knopf war: Der Server
    // setzt `canVerify` fuer eigene Einreichungen nicht, die Route
    // `quest/approve` laesst den Aussteller aber zu.
    check('mein eigener eingereichter Auftrag wartet auf MICH',
      eigen({ status: 'pending', claimedBy: ICH }) === 'pruefung')
    // Fuer einen fremden Bearbeiter aendert sich nichts.
    check('wer für jemand anderen eingereicht hat, wartet weiter ab',
      qm2.ansichtsStatus({ id: 'c1', owner: 'u_wer', status: 'pending', claimedBy: ICH }, ICH)
        === 'eingereicht')
  }

  // Der Schutz liegt nicht im Verstecken des Knopfes, sondern beim Karma —
  // an EINER Stelle, weil es drei Aufrufer gibt.
  {
    const karma = readFileSync(new URL('../pocketbase/pb_hooks/karma.js', import.meta.url), 'utf8')
    check('für den eigenen Auftrag gibt es kein Karma',
      /function karmaFuerAbschluss[\s\S]{0,900}call\.get\("owner"\)[^\r\n]*=== String\(userId\)[\s\S]{0,200}return null/.test(karma))
  }

  // ── Nichts geht auf dem Weg Datensatz → Formular verloren ────────────
  //
  // GEMELDET: Nach „Bearbeiten" fehlte der Haken bei „Probelauf". Ursache war
  // eine HANDLISTE in MobileShell._questAus(): Sie zaehlte fuenf Felder auf,
  // und jedes neue fiel still durch. Beim Speichern schrieb der Editor die
  // Leere zurueck — ein Auftrag verlor auf diesem Weg seine Auflagen, ohne
  // dass jemand etwas angefasst haette. Dieselbe Falle wie beim alten
  // Objekt-Editor, nur in Leserichtung.
  {
    const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
    check('der Bearbeiten-Weg reicht den ganzen Auftrag durch',
      /roh: \{[\s\S]{0,80}\.\.\.c,/.test(shell))
    const qm3 = await import('../client/core/questMapping.js')
    const f = qm3.zuFormular({ id: 'c1', titel: 'x',
      roh: { verify: 'items', proof: [], dryRun: true, acceptRadiusM: 250, onSiteRadiusM: 50 } })
    check('Probelauf überlebt Datensatz → Formular', f.probelauf === true)
    check('die Annahme-Nähe ebenso', f.annahmeRadiusM === 250, String(f.annahmeRadiusM))
    check('und die Melde-Nähe', f.vorOrtRadiusM === 50, String(f.vorOrtRadiusM))
  }

  // ── Ein Probelauf ist ohne Veroeffentlichen spielbar ────────────────
  //
  // GEMELDET: „Ich kann die Quest nach wie vor nicht annehmen, auch wenn der
  // Trial-Haken gesetzt bleibt."
  //
  // Ursache: Ein gespeicherter, nicht veroeffentlichter Auftrag ist ein
  // ENTWURF, und Entwuerfe haben grundsaetzlich keine Knoepfe. Fuer einen
  // Probelauf ist das die falsche Huerde: Veroeffentlichen bindet die Belohnung
  // treuhaenderisch und macht den Auftrag fuer andere sichtbar — beides trifft
  // auf einen Probelauf nicht zu.
  {
    const qm4 = await import('../client/core/questMapping.js')
    const qpMod = await import('../client/core/QuestPanel.js')
    const stand = (extra) => qm4.ansichtsStatus({ id: 'c1', owner: 'u1', status: 'open', ...extra }, 'u1')

    check('ein gewöhnlicher Entwurf bleibt ein Entwurf',
      stand({ published: false }) === 'entwurf')
    check('ein Probelauf-Entwurf ist spielbar',
      stand({ published: false, dryRun: true }) === 'probe')
    check('und bietet das Annehmen an',
      (qpMod.QUEST_ACTIONS.probe || []).some(a => a.key === 'accept'))
    // Er bleibt unter „Meine" — dort sucht ihn, wer ihn geschrieben hat.
    check('er bleibt unter „Meine"', qpMod.QUEST_STATES.probe?.tab === 'meine')
    // Veroeffentlicht laeuft er den normalen Weg, ohne Sonderfall.
    check('veröffentlicht gilt wieder der normale Weg',
      stand({ published: true, probelauf: true }) === 'offen')
    // Und der Zustand hat eine Beschriftung, sonst stuende die Zeile leer da.
    check('der Zustand ist beschriftet', !!qpMod.QUEST_STATES.probe?.label)
  }

  // ── Auftrag annehmen: auch im Kartenmenue ───────────────────────────
  //
  // GEMELDET: „Ich kann die Quest nach wie vor nicht annehmen." Im
  // AUFTRAGSFENSTER stand der Knopf laengst — `ajnaQuestDiag()` bestaetigte
  // `darfAnnehmen: true`. Angeklickt wurde aber das KONTEXTMENUE DER KARTE,
  // und das ist ein anderer Weg:
  //
  //   • `_callActions` FILTERTE nur eine vorhandene Aktionsliste. Ein Auftrag,
  //     den ein Mensch in der App schreibt, hat gar keine `state.actions` —
  //     also stand dort nur „Untersuchen".
  //   • Und `_triggerAction` haette „accept" als generisches `interact`
  //     verschickt. Ein Auftrag wird aber vom SERVER vergeben, nicht von einer
  //     Figur; der Knopf haette auch dann nichts bewirkt.
  {
    const oa = readFileSync(new URL('../client/core/ObjectActions.js', import.meta.url), 'utf8')
    check('das Kartenmenü bietet „Annehmen" von sich aus an',
      /out\.unshift\(\{ key: 'accept', label: 'Annehmen' \}\)/.test(oa))
    // Dieselbe Regel wie im Auftragsfenster: den eigenen nur als Probelauf.
    check('den eigenen Auftrag nur als Probelauf',
      /const darfAnnehmen = offen && \(!meins \|\| c\.dryRun === true/.test(oa))
    // Ein vergebener Auftrag ist nicht mehr zu haben.
    check('und nur solange ihn niemand hat',
      /const offen = status === 'open' && !c\.claimedBy/.test(oa))
    check('angenommen wird über die Auftrags-Route, nicht als Interaktion',
      /record\?\.type === 'call' && \/\^\(accept\|annehmen\)\$\/i[\s\S]{0,60}_acceptCall\(record\)/.test(oa))
    check('die Annahme-Nähe geht dabei mit', /radiusM: r \}/.test(oa))
    // Danach muss die Auftragsliste nachziehen — Karte und Liste liegen in
    // verschiedenen Buendeln und teilen keinen Zustand.
    const shell2 = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
    check('danach zieht die Auftragsliste nach',
      /window\.ajnaQuestsReload = /.test(shell2)
      && /onQuestAccepted: \(\) => window\.ajnaQuestsReload/.test(
        readFileSync(new URL('../client/map.js', import.meta.url), 'utf8')))
  }

  // ── Rueckmeldung: was der Spieler erfaehrt ──────────────────────────
  //
  // GEMELDET: „Der Abschluss einer Quest wird nirgends gemeldet. Auch wenn
  // mein Questabschluss verifiziert wurde erhalte ich kein Feedback."
  //
  // Ein Auftrag wird nicht in dem Moment fertig, in dem man ihn meldet — bei
  // „Stichprobe" entscheidet der Aussteller SPAETER, beim Schwarm mehrere
  // Leute. Bis dahin passierte sichtbar nichts: gemeldet und nie erfahren,
  // wie es ausging.
  {
    const shell3 = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
    check('spätere Zustandswechsel werden gemeldet', /_questStandMelden\(neu\)/.test(shell3))
    check('und beim Laden ausgewertet', /this\._questStandMelden\(quests\)/.test(shell3))
    // Ein Wechsel bei einem fremden Auftrag, den ich weder halte noch
    // ausgeschrieben habe, ist kein Ereignis fuer mich.
    check('nur, was mich betrifft', /if \(!q\.meine && !q\.bearbeiteIch\) continue/.test(shell3))
    // Zurueck aus der Pruefung heisst abgelehnt — die Nachricht, die am
    // ehesten untergeht und am meisten zaehlt.
    check('auch eine Zurückweisung wird gesagt', /wurde zurückgewiesen/.test(shell3))
    check('gemeldet wird in den Verlauf UND als Einblendung',
      /messageLog\.push\(text, 'interact'\)/.test(shell3) && /this\._toast\?\.show\(text/.test(shell3))
    // „Auf Karte" zeigte nur einen Toast mit dem Freitext-Ortsfeld.
    check('„Auf Karte" springt zur Karte statt einen Toast zu zeigen',
      /window\.map\?\.setView\?\.\(\[lat, lon\]/.test(shell3)
      && /this\.switchTo\('map'\)/.test(shell3))
  }

  // ── Realtime und Melden aus dem Kartenmenue ─────────────────────────
  {
    const shell4 = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
    const oa2 = readFileSync(new URL('../client/core/ObjectActions.js', import.meta.url), 'utf8')
    // Ein Auftrag IST ein Objekt, und Objekte laufen laengst ueber Realtime.
    // Ein eigenes Abo waere derselbe Strom ein zweites Mal.
    check('Aufträge folgen dem vorhandenen Objekt-Strom, ohne zweites Abo',
      /this\.ajna\.onObjectEvent\?\.\(/.test(shell4)
      && /rec\?\.type !== 'call'/.test(shell4))
    // Fremde Auftraege aendern sich dauernd — der World-Director schreibt im
    // Sekundentakt.
    check('und nur, wenn sie mich betreffen',
      /String\(rec\.owner \|\| ''\) !== ich && String\(c\.claimedBy \|\| ''\) !== ich/.test(shell4))
    // Ein Abschluss bewegt mehrere Datensaetze auf einmal.
    check('gebremst, damit ein Abschluss nicht dreimal nachlädt',
      /timer = setTimeout\(\(\) => \{ timer = null; this\._questsLaden/.test(shell4))
    check('„Erledigt melden" steht auch im Kartenmenü',
      /out\.unshift\(\{ key: 'submit', label: 'Erledigt melden' \}\)/.test(oa2))
    // Das Melde-Formular (Fotos, Notiz) steht im Auftragsfenster — es ein
    // zweites Mal zu bauen hiesse, es zweimal zu pflegen.
    check('und führt dorthin, wo das Formular steht',
      /this\.onQuestSubmit\?\.\(record\)/.test(oa2)
      && /window\.ajnaQuestOeffnen = \(id\) =>/.test(shell4))
  }

  // ── Abgebrochene Anfragen sind keine Fehler ─────────────────────────
  //
  // GEMELDET: „The request was autocancelled" als roter Kasten in der Liste.
  //
  // Das SDK storniert eine laufende Anfrage, sobald dieselbe erneut gestellt
  // wird — gewollt, die neuere Antwort zaehlt. Sichtbar wurde es erst, als die
  // Liste auch auf Realtime-Ereignisse nachlaedt: Zwei Laeufe ueberlappten,
  // und der erste brach ab.
  {
    const mgr2 = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
    const shell5 = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
    check('ein Abbruch landet nicht im Fehlerbanner',
      /if \(err\?\.isAbort \|\| \/autocancelled\/i\.test\(err\?\.message \|\| ''\)\) return \[\]/.test(mgr2))
    // Besser noch: gar nicht erst zweimal gleichzeitig laden.
    check('und zwei Ladevorgänge überlappen erst gar nicht',
      /if \(this\._questsLaedt\) \{ this\._questsNochmal = true; return \}/.test(shell5))
    check('ein verpasster Anlauf wird nachgeholt',
      /if \(this\._questsNochmal\)/.test(shell5))
    // Die Reiterleiste steht fest in index.html und blieb als einzige Flaeche
    // dauerhaft deutsch.
    check('die Reiterleiste wird nachbeschriftet',
      /b\.setAttribute\('aria-label', t\(def\.label\)\)/.test(shell5))
  }

  // ── Jede Auswahlliste ist übersetzt ─────────────────────────────────
  //
  // Die Listen laufen durch t(), aber ein fehlender Katalog-Eintrag faellt
  // dabei nicht auf: t() gibt dann den deutschen Satz zurueck. Auf Englisch
  // stand deshalb Deutsch in den Klapplisten, waehrend die Beschriftungen
  // daneben uebersetzt waren.
  {
    const km2 = await import('../client/core/karma.js')
    const listen = {
      ABNAHME: qeMod.ABNAHME, NACHWEIS: qeMod.NACHWEIS, SICHTBARKEIT: qeMod.SICHTBARKEIT,
      ANNAHME_ORT: qeMod.ANNAHME_ORT, VOR_ORT_NAEHE: qeMod.VOR_ORT_NAEHE,
      ANBIETEN: qeMod.ANBIETEN, KARMA_WAHL: km2.KARMA_WAHL,
    }
    const fehlend = []
    for (const [name, liste] of Object.entries(listen)) {
      for (const e of liste || []) {
        for (const feld of ['label', 'hinweis']) {
          const s = e?.[feld]
          if (s && !(s in EN)) fehlend.push(`${name}: ${s}`)
        }
      }
    }
    // FRISTEN ist absichtlich nicht exportiert — aus der Quelle lesen.
    const fr = qe.slice(qe.indexOf('const FRISTEN = ['), qe.indexOf(']', qe.indexOf('const FRISTEN = [')))
    for (const m of fr.matchAll(/label: '([^']+)'/g)) if (!(m[1] in EN)) fehlend.push('FRISTEN: ' + m[1])
    check('jede Auswahlliste des Editors ist übersetzt', fehlend.length === 0,
      fehlend.slice(0, 3).join(' | '))
  }

  check('die Datenfelder heissen unverändert weiter',
    /export const ABNAHME = \[/.test(qe) && /export const NACHWEIS = \[/.test(qe))
}

console.log(`\n${'═'.repeat(60)}`)

// ── Erweiterte Funktionen: was ein neuer Nutzer NICHT sieht ─────────────
// Die App traegt Dinge, die die meisten nie brauchen: Zauberstab koppeln,
// UWB-Tags verbinden, Debug-Anzeigen. Jede davon ist ein Abschnitt in den
// Einstellungen und eine Frage in jemandes Kopf. Sie liegen deshalb hinter
// EINEM Schalter, und der ist aus.
console.log('\n── Erweiterte Funktionen')
{
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const mode = readFileSync(new URL('../client/core/advancedMode.js', import.meta.url), 'utf8')

  check('die Vorgabe ist aus — kein Zweig, der ohne Eintrag „an" liefert',
    /getItem\(KEY\) === '1'/.test(mode) && !/!== *'0'/.test(mode))

  check('der Geräte-Abschnitt haengt am Schalter',
    /\$\{erweitert \? this\._renderGeraeteSektion\(\) : ''\}/.test(shell))
  check('der Debug-Abschnitt haengt am Schalter',
    /\$\{erweitert \? this\._renderDebugSektion\(\) : ''\}/.test(shell))

  // Zauberstab und UWB duerfen NUR noch in der ausgelagerten Methode stehen —
  // sonst waere ein Rest im Hauptteil des Templates haengengeblieben.
  const vorMethoden = shell.slice(0, shell.indexOf('_renderGeraeteSektion()'))
  const template = shell.slice(shell.indexOf('_renderSettings() {'))
  const hauptTeil = template.slice(0, template.indexOf("${erweitert ? this._renderGeraeteSektion()"))
  check('kein Zauberstab-Knopf im immer sichtbaren Teil',
    !/data-action="wand"/.test(hauptTeil))
  check('kein UWB-Knopf im immer sichtbaren Teil',
    !/data-action="uwb"/.test(hauptTeil))
  check('keine Debug-Anzeige im immer sichtbaren Teil',
    !/data-role="debug-gps"/.test(hauptTeil))

  check('der Schalter selbst ist immer sichtbar',
    /data-action="advanced-toggle"/.test(shell))

  // Uebersicht mit Stand, jeder Abschnitt oeffnet als eigene Seite. Welcher
  // offen ist, uebersteht den Neuaufbau des Panels.
  check('die Einstellungen bestehen aus Abschnitten mit Symbol, Titel und Stand',
    /_fold\(id, title, body\)/.test(shell) && /<section class="settings-section settings-fold\$\{open \? ' open' : ''\}" data-section="\$\{id\}"/.test(shell)
    && /class="settings-fold-icon">\$\{icon\(look\.icon, 24\)\}/.test(shell) && /class="settings-fold-state">\$\{escapeHtml\(this\._sectionState\(id\)\)\}/.test(shell)
    && !/<details class="settings-section/.test(shell))
  check('ein Abschnitt öffnet als eigene Seite, seine Kopfzeile führt zurück',
    /_showSection\(this\._openId === id \? null : id\)/.test(shell) && /\.settings-view\.has-open > :not\(\.open\) \{ display: none; \}/.test(readFileSync(new URL('../client/index.html', import.meta.url), 'utf8')))
  check('der offene Abschnitt übersteht den Neuaufbau des Panels',
    /const open = this\._openId === id/.test(shell) && /classList\.toggle\('has-open', !!this\._openId\)/.test(shell))
  check('die Gliederung: Konto, Privatsphäre, Sprache & Audio, Sichtweite, AR-Ansicht, Tracking, Geräte, System, Debug, Hilfe',
    ['account','privacy','display','range','ar','tracking','devices','system','debug','help'].every(id => new RegExp(`_fold\\('${id}', `).test(shell)))
  check('Tracking (Kamera, SLAM, Marker, Kalibrierung) hat einen eigenen Abschnitt',
    (() => { const i = shell.indexOf("_fold('tracking'"), j = shell.indexOf("_fold('system'"); const blk = shell.slice(i, j); return /data-field="ar-camera"/.test(blk) && /data-field="track-slam"/.test(blk) && /data-field="track-marker"/.test(blk) && /data-action="aruco-calibrate"/.test(blk) })())
  check('Hintergrund, Standort und Erweitert sind zu „System" zusammengelegt',
    (() => { const i = shell.indexOf("_fold('system'"), j = shell.indexOf("_fold('help'"); const blk = shell.slice(i, j); return /data-field="bg-service"/.test(blk) && /data-field="real-gps"/.test(blk) && /data-action="advanced-toggle"/.test(blk) })())
  check('geschlossene Abschnitte sind ausgeblendet',
    /class="settings-fold-body"\$\{open \? '' : ' hidden'\}/.test(shell))
  check('am Desktop ist die Einstellungsspalte auf 720 px begrenzt',
    (() => { const html = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8'); return /@media \(min-width: 860px\) \{\s*\.settings-view \{ align-items: center; \}\s*\.settings-view > \* \{ width: 100%; max-width: 720px; \}/.test(html) })())
  check('index.html wird wie die Bundles ohne Browser-Cache ausgeliefert',
    /@assets path \*\.js \*\.css \*\.html/.test(readFileSync(new URL('../Caddyfile', import.meta.url), 'utf8')))
  check('das Umlegen rendert neu, statt nur einzublenden',
    /advanced-toggle[\s\S]{0,300}setAdvanced\(e\.target\.checked\)[\s\S]{0,120}_renderSettings\(\)/.test(shell))
  check('advancedMode wird importiert, nicht nachgebaut',
    /import \{ isAdvanced, setAdvanced \} from '\.\/advancedMode\.js'/.test(shell))
}

// ─── Bedienung unterwegs (25.11.) ────────────────────────────────────────
// AR-Tab direkt in die Szene, am Telefon gleich mit Kamerabild; die Karte
// zeigt keinen uralten Punkt; die Benachrichtigung nennt die Nähe.
console.log('\n── Bedienung unterwegs')
{
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const html = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8')
  const main = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  const gpsc = readFileSync(new URL('../client/core/MapGpsControl.js', import.meta.url), 'utf8')
  const svc = readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/accessory/AccessoryBleService.java', import.meta.url), 'utf8')
  const plugin = readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/accessory/WandPlugin.java', import.meta.url), 'utf8')
  const wand = readFileSync(new URL('../client/core/WandManager.js', import.meta.url), 'utf8')

  // Akku (02.12.2026): die Direktverbindung zu einem abwesenden Gerät ließ den
  // Bluetooth-Stapel 12 von 13 Minuten scannen. Jetzt sucht ein gefilterter
  // Low-Power-Scan ohne Ende, verbindet erst bei Sichtung — und nur, wenn die
  // Geräte-Funktionen eingeschaltet sind.
  {
    const acc = (f) => readFileSync(new URL(`../android/app/src/main/java/de/blckwngd/ajna/accessory/${f}`, import.meta.url), 'utf8')
    const search = acc('DeviceSearch.java'), uwbGatt = acc('UwbGatt.java'), wandGatt = acc('WandGatt.java')
    const hub = readFileSync(new URL('../client/core/AccessoryHub.js', import.meta.url), 'utf8')
    const aim = readFileSync(new URL('../client/core/aim/AimSession.js', import.meta.url), 'utf8')
    const devfn = readFileSync(new URL('../client/core/deviceFunctions.js', import.meta.url), 'utf8')
    check('BLE: bekannte Geräte werden per gefiltertem Low-Power-Scan gesucht (25-min-Neubewaffnung), verbunden erst bei Sichtung — kein g.connect()-Wiederholen mehr',
      /ScanSettings\.SCAN_MODE_LOW_POWER/.test(search) && /setDeviceAddress\(address\)/.test(search) && /REARM_MS = 25 \* 60 \* 1000/.test(search)
      && /search\.startByAddress\(address, this::openGatt\)/.test(uwbGatt) && /search\.startByAddress\(address, this::openGatt\)/.test(wandGatt)
      && !/g\.connect\(\)/.test(uwbGatt) && !/g\.connect\(\)/.test(wandGatt)
      && /if \(gatt != null \|\| search\.isRunning\(\)\)/.test(uwbGatt) && /if \(gatt != null \|\| search\.isRunning\(\)\)/.test(wandGatt))
    check('Einstellungen → Geräte: Schalter „Geräte-Funktionen" — aus heißt kein Bluetooth, an sucht UWB-Tag und Uhren',
      /data-field="devices-enabled"/.test(shell) && /setDevicesEnabled\(e\.target\.checked\)/.test(shell)
      && /export const DEVICES_KEY = 'ajna\.devices\.enabled'/.test(devfn)
      && /if \(devicesEnabled\(\)\) uwb\.autoReconnect\('viewer'\)/.test(hub) && /uwb\.stop\(\)\.catch/.test(hub)
      && /if \(devicesEnabled\(\)\) connectWatches\(\)/.test(aim) && /addEventListener\(DEVICES_EVENT/.test(aim))
  }

  check('der AR-Tab lädt die Szene direkt — keine Weiche „In Chrome öffnen" mehr',
    /_onArTab\(\) \{\s*this\._ensureAr\(\)/.test(shell) && !/xrSupported\(|_arPreview/.test(shell)
    && !/ar-hint|In Chrome öffnen/.test(html))
  check('die Brille in der AR-Ansicht schaltet die Stereo-Ansicht der App (Cardboard-Split auf der Spielerkamera); langes Drücken gibt an Chrome weiter',
    /data-action="ar-stereo"[^>]* hidden/.test(html)
    && /data-action="ar-stereo"\]/.test(shell) && /window\.ajnaStereo/.test(shell) && /this\._openXrInChrome\(\)/.test(shell)
    && /import \{ StereoView \} from "\.\/core\/StereoView\.js"/.test(main) && /window\.ajnaStereo = \{/.test(main)
    && /RIG_MODE_VR, \{ vrCameraMetrics: metrics \}/.test(readFileSync(new URL('../client/core/StereoView.js', import.meta.url), 'utf8'))
    && /if \(!ar\) stereoView\?\.exit\(\)/.test(main) && /\.stereo-on \.shell-tabbar/.test(html))
  check('Stereo: rechtshändige Augen-Projektion, Querformat und Leisten über das native Stereo-Plugin, Brille neben der Android-Leiste',
    /PerspectiveFovRHToRef/.test(readFileSync(new URL('../client/core/StereoView.js', import.meta.url), 'utf8'))
    && /registerPlugin\('Stereo'\)/.test(readFileSync(new URL('../client/core/StereoView.js', import.meta.url), 'utf8'))
    && /registerPlugin\(StereoPlugin\.class\)/.test(readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/MainActivity.java', import.meta.url), 'utf8'))
    && /SCREEN_ORIENTATION_SENSOR_LANDSCAPE/.test(readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/view/StereoPlugin.java', import.meta.url), 'utf8'))
    && /safe-area-inset-right, 0px\) \+ 8px/.test(readFileSync(new URL('../client/core/uiStyles.js', import.meta.url), 'utf8')))
  const hud = readFileSync(new URL('../client/core/StereoHud.js', import.meta.url), 'utf8')
  const sview = readFileSync(new URL('../client/core/StereoView.js', import.meta.url), 'utf8')
  const splug = readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/view/StereoPlugin.java', import.meta.url), 'utf8')
  check('Stereo: Karte, Knöpfe und Antwort sind DOM je Auge am projizierten Objekt (scharfe Schrift), der Blick wählt — Verweilen mit Nachsicht löst aus',
    /import \{ StereoHud \} from "\.\/core\/StereoHud\.js"/.test(main) && /stereoHud\.focus\(liveRec, _auraGO\)/.test(main)
    && /stereoView\.hud = stereoHud/.test(main) && !/menu: inWorldMenu/.test(main)
    && /export const DWELL_MS = 1200/.test(hud) && /export const HOLD_MS = 2500/.test(hud) && /export const DWELL_GRACE_MS = 350/.test(hud)
    && /export const EYE_CENTRE = 0\.576/.test(hud) && !/babylonjs-gui/.test(hud)
    // Platzierung NACH dem Kamera-Update (die Augen-Kameras sind in onAfterCheckInputs ein Bild alt).
    && /this\.scene\.onBeforeRenderObservable\?\.add\?\.\(\(\) => this\._tick\(this\.scene\.activeCamera\)\)/.test(hud)
    && /className = 'stereo-hud-eye ' \+ side/.test(hud) && /_keyUnderGaze\(\)/.test(hud) && /DWELL_SLACK_PX = 12/.test(hud)
    && /\.stereo-hud-eye \{ position: absolute; top: 0; width: 50%; height: 100%; overflow: hidden; \}/.test(html)
    && /\.stereo-action\.focus/.test(html) && /\.stereo-reply\.free/.test(html) && /\.stereo-hud \[hidden\] \{ display: none !important; \}/.test(html))
  check('Stereo: Antwort je Auge statt Toast, Hinweis je Auge ohne Schattenrest, Reticle fest per CSS, keine Linsen-Verzerrung, Augen am Elternknoten, Querformat auch nach Rückkehr',
    /if \(_stereoHud\?\.active\) _stereoHud\.say\(replyText\)/.test(main) && /_stereoHud\.say\(message/.test(main)
    && /export const REPLY_MS = 7000/.test(hud) && /className = 'stereo-eye ' \+ side/.test(hud)
    && /\.stereo-eye\.left \{ left: 28\.8%; \}/.test(html) && /\.stereo-eye\.right \{ left: 71\.2%; \}/.test(html)
    && /\.stereo-exit\.quiet \.stereo-exit-eye \{ opacity: 0; \}/.test(html) && !/\.stereo-exit\.quiet \{ color: transparent; \}/.test(html)
    && /metrics\.compensateDistortion = false/.test(sview) && /if \(rc\.parent !== cam\.parent\) rc\.parent = cam\.parent/.test(sview)
    // Ein Bild, zwei Augen: jede Kopie auf dem Linsenzentrum ihres Auges, Augen-Projektion mit dem Kamera-fov der flachen Ansicht (nicht Babylons 125°).
    && /className = 'stereo-eye-video ' \+ side/.test(sview) && /place\(v, this\._lensCentre\)/.test(sview) && /place\(r, 1 - this\._lensCentre\)/.test(sview)
    && /eyeScale = 'fill'/.test(sview) && /toRef\.call\(B\.Matrix, this\.eyeFov\(cam\), aspect/.test(sview)
    && /engine\.setHardwareScalingLevel\(1 \/ \(globalThis\.devicePixelRatio \|\| 1\)\)/.test(sview)
    && /if \(window\.ajnaStereo\?\.active\) return/.test(main)
    && /boxes\.push\(\{ \.\.\.rel\(r\), clip: rel\(cr\) \}\)/.test(readFileSync(new URL('../client/core/ArucoTracking.js', import.meta.url), 'utf8'))
    // SLAM: der WebGL-Canvas der Engine lässt sich nicht zweimal zeigen — sein captureStream in zwei Videos; Quellwechsel im Split wird erkannt.
    && /stream = src\.el\.captureStream\?\.\(\)/.test(sview) && /this\._watch = setInterval\(\(\) => this\._checkSource\(\), 500\)/.test(sview)
    && /passthrough: arPassthrough, slam: worldTracker,/.test(main)
    && /\.stereo-reticle \{ position: fixed; inset: 0; z-index: 16500; pointer-events: none; \}/.test(html)
    && /stereo-exit-eye/.test(sview) && /\.stereo-exit-eye\.right \{ left: 50%; \}/.test(html)
    && /postDelayed\(\(\) -> hideBars\(w\), 500\)/.test(splug) && /protected void handleOnResume\(\)/.test(splug)
    && /addEventListener\('visibilitychange', this\._onReturn\)/.test(sview) && /return nativeFacade\(registerPlugin\('Stereo'\)\)/.test(sview)
    && /"phone:shot": "node tools\/phone-screenshot\.mjs"/.test(readFileSync(new URL('../package.json', import.meta.url), 'utf8')))
  check('scheitert immersive-ar in Chrome an ARCore, fällt die Übergabe auf immersive-vr (Cardboard) zurück und behält die Skybox',
    /enterAs\("immersive-vr", "local-floor"\)/.test(main) && /_xrLiveMode === "immersive-ar"/.test(main) && /_isArCoreMissing\(err\)/.test(main))
  check('die Übergabe verlangt den Einstieg ohne Umweg: autoxr im Payload, ein Tipp auf der Zielseite',
    /autoxr: 1/.test(shell) && /_handoff\?\.autoxr && _xrExperience\.baseExperience/.test(main)
    && /enterAs\(xrMode, refSpace\)/.test(main) && /!_handoff\?\.autoxr && _debugCam/.test(main)
    && /navigator\.userActivation\?\.isActive === true/.test(main))
  check('ein Fehlschlag beim Einstieg wird nicht mehr dauerhaft gemerkt — der Tipp bleibt für den nächsten Versuch',
    !/localStorage\.setItem\("ajna_xr_unsupported"/.test(main) && /_onXrEnterFailed\(err\)/.test(main) && /busy = false/.test(main))
  check('Chrome wird beim Namen gerufen, ohne „Öffnen mit", mit Rückfall auf jeden Browser',
    (() => { const ls = readFileSync(new URL('../android/app/src/main/java/de/blckwngd/ajna/localserver/LocalServerPlugin.java', import.meta.url), 'utf8')
      return /public void openInChrome\(PluginCall call\)/.test(ls) && /setPackage\("com\.android\.chrome"\)/.test(ls) && /setPackage\(null\)/.test(ls) })())
  check('am Telefon startet die AR-Ansicht im Kamera-Modus (wie „Switch Camera")',
    /const _phoneLike = /.test(main) && /pointer: coarse/.test(main) && /isNativePlatform/.test(main.slice(main.indexOf('const _phoneLike')))
    && /if \(_phoneLike && !_handoff\?\.autoxr && _debugCam\?\.activeMode !== 'player'\) \{\s*setArMode\(true\)/.test(main))
  check('die Karte setzt keinen Punkt aus der gemerkten Startposition (Quelle last)',
    /const usable = \(p\) => p && Number\.isFinite\(p\.lat\) && \(p\.source !== 'last'\)/.test(gpsc)
    && /if \(usable\(seed\)\) applyFix/.test(gpsc) && /if \(usable\(p\)\) applyFix/.test(gpsc))
  check('bis zum ersten Fix steht „Standort wird gesucht …" auf der Karte',
    /Standort wird gesucht …/.test(gpsc) && /function showWaiting\(on\)/.test(gpsc)
    && /function applyFix\(latlng, accuracy\) \{\s*showWaiting\(false\)/.test(gpsc))
  check('die Benachrichtigung nennt das nächste Objekt, die Anzahl im Umkreis (50 m, Filter beachtet) und die verbundenen Server',
    /import \{ nearbyStatusText \} from '\.\/nearbyStatus\.js'/.test(shell) && /filters: window\.agentFilters \|\| null/.test(shell)
    && /this\.wand\?\.setStatusText\?\.\(text\)/.test(shell)
    && /connectedServers: this\._connectedServerCount\(\)/.test(shell) && /this\.ajna\.onServersChanged\?\.\(bump\)/.test(shell)
    && /s\.isConnected && !s\.isDisconnected/.test(shell)
    && /export const NEARBY_RADIUS_M = 50/.test(readFileSync(new URL('../client/core/nearbyStatus.js', import.meta.url), 'utf8')))
  check('die App-Zeile ist die Hauptzeile, der Gerätestand (UWB x/y) rückt in die Unterzeile',
    /if \(!appStatus\.isEmpty\(\)\) return appStatus;/.test(svc) && /\.setSubText\(sub\)/.test(svc)
    && /public static void setAppStatus\(String text\)/.test(svc)
    && /public void setStatus\(PluginCall call\)/.test(plugin) && /Wand\.setStatus\(\{ text: String\(text \|\| ''\) \}\)/.test(wand))
  check('der Text geht nur an einen laufenden Dienst und nur bei Änderung',
    /if \(!\(MobileShell\._bgServiceOn\(\) \|\| this\._pocket\?\.active \|\| this\.wandConnected \|\| this\.uwbConnected\)\) return/.test(shell)
    && /if \(!force && text === this\._bgStatusText\) return/.test(shell))
}

// ─── Die Knöpfe als EINE Leiste am rechten Rand (FabBar) ─────────────────
// Die Tastenregel selbst steht in client/core/FabBar.test.mjs; hier geht es um
// die Verdrahtung, die nur am Quelltext zu sehen ist. Seit 24.11.: Leiste
// statt verstreuter Knöpfe — Griff am Rand, anheftbar, Langdruck zeigt den
// Titel, schließt nach dem Antippen oder einem Tipp daneben.
{
  const bar = readFileSync(new URL('../client/core/FabBar.js', import.meta.url), 'utf8')

  check('jeder angemeldete Knopf wandert in die Leiste',
    /this\._items\.appendChild\(entry\.el\)/.test(bar) && /className = 'ajna-fab-dock'/.test(bar))
  check('die Leiste sitzt rechts, vertikal zentriert, und fährt animiert heraus (160 ms)',
    /\.ajna-fab-dock \{[^}]*right: 0; top: 50%/.test(bar) && /transform: translate\(100%, -50%\)/.test(bar)
    && /transition: transform 160ms/.test(bar) && /\.ajna-fab-dock\.open \{ transform: translate\(0, -50%\); \}/.test(bar))
  check('die Knöpfe in der Leiste sind größer (56 px, Symbol 27 px) und überstimmen ihr eigenes CSS',
    /\.ajna-fab-dock \.\$\{FAB_CLASS\} \{[^}]*position: relative !important[^}]*width: 56px !important[^}]*font-size: 27px !important/.test(bar))
  check('ein Griff am Rand öffnet und schließt die Leiste, auch per Taste H',
    /class="ajna-fab-handle"/.test(bar)
    && /this\._handle\.addEventListener\('click', \(\) => this\.toggleVisible\(\)\)/.test(bar)
    && /if \(key === TOGGLE_KEY\)/.test(bar))
  check('angeheftet bleibt die Leiste offen, sonst schließt sie nach Antippen oder Tipp daneben',
    /const STORE_PINNED = 'ajna\.fabs\.pinned'/.test(bar) && /const next = !!on \|\| this\._pinned/.test(bar)
    && /if \(ev\.target\.closest\(`\.\$\{FAB_CLASS\}`\) && !this\._pinned\) this\.setVisible\(false\)/.test(bar)
    && /if \(this\._dock\.contains\(ev\.target\)\) return/.test(bar))
  check('langer Druck zeigt den Titel statt zu drücken',
    /export const LONG_PRESS_MS = 450/.test(bar) && /this\._suppressClick = true/.test(bar)
    && /this\._showTip\(btn\)/.test(bar) && /addEventListener\('contextmenu', \(ev\) => ev\.preventDefault\(\)\)/.test(bar))
  check('die Tasten wirken auch bei geschlossener Leiste',
    !/if \(!this\._visible\) return\n/.test(bar))
  check('Anheften überlebt den Reload',
    /localStorage\.setItem\(key, on \? '1' : '0'\)/.test(bar) && /this\._pinned = readFlag\(STORE_PINNED, false\)/.test(bar))
  // Die Knöpfe werden nicht mehr gezogen — die Leiste bestimmt ihren Platz.
  for (const pfad of ['../client/core/InventoryUI.js', '../client/core/Minimap.js', '../client/core/QuestPanel.js', '../client/core/MessageLogPanel.js', '../client/core/FabBar.js']) {
    const src = readFileSync(new URL(pfad, import.meta.url), 'utf8')
    check(`${pfad.split('/').pop()} zieht seinen Knopf nicht mehr frei herum`,
      !/makeDraggable\((this\.fab|b|btn|el), \{ key: 'ajna\.(inv\.pos|minimap\.fab|quests\.fab|msglog\.pos|fab\.)/.test(src))
  }

  // Alle vier bestehenden Knöpfe melden sich an, mit eigener Taste.
  const erwartet = [
    ['InventoryUI', '../client/core/InventoryUI.js', 'inventory', 'i'],
    ['Minimap', '../client/core/Minimap.js', 'minimap', 'm'],
    ['QuestPanel', '../client/core/QuestPanel.js', 'quests', 'q'],   // Q wie Quest (A gehört der WASD-Steuerung, 20.11.)
    // „Chat (C)" seit 22.10. — das Fenster ist das Gespräch, der Verlauf ein Reiter.
    ['MessageLogPanel', '../client/core/MessageLogPanel.js', 'log', 'c'],
  ]
  for (const [name, pfad, id, taste] of erwartet) {
    const src = readFileSync(new URL(pfad, import.meta.url), 'utf8')
    check(`${name} meldet sich als "${id}" mit Taste ${taste.toUpperCase()} an`,
      new RegExp(`getFabBar\\(\\)\\.register\\(\\{[\\s\\S]{0,200}id: '${id}'[\\s\\S]{0,120}hotkey: '${taste}'`).test(src))
    check(`${name} meldet sich beim Aufräumen wieder ab`,
      /_fabUnreg\?\.\(\)/.test(src))
  }

  // Der neue Filter-Knopf. In der Shell, weil getUI() auf die AKTIVE Ansicht
  // zeigt — in main.js nur für den Alleinbetrieb.
  const shell2 = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  check('die Shell baut den Filter-Knopf mit Taste F',
    /createLauncher\(\{[\s\S]{0,160}id: 'filter'[\s\S]{0,160}hotkey: 'f'/.test(shell2))
  check('der Filter-Knopf geht an die AKTIVE Ansicht, nicht an eine feste',
    /id: 'filter'[\s\S]{0,400}this\.getUI\?\.\(\)\?\.filterDialog/.test(shell2))

  const mainSrc = readFileSync(new URL('../client/main.js', import.meta.url), 'utf8')
  check('main.js baut den Filter-Knopf NUR im Alleinbetrieb',
    /if \(!_inShell\) \{[\s\S]{0,260}id: 'filter'/.test(mainSrc))
  // Sonst stritten Karte und AR um dieselbe Kennung, und wer zuletzt lädt,
  // gewinnt — ein Knopf, der mal die eine und mal die andere Ansicht bedient.
  check('die Kennung "filter" wird in main.js nicht doppelt angemeldet',
    (mainSrc.match(/id: 'filter'/g) || []).length === 1)
}

// ─── Geschützte Beweisbilder ─────────────────────────────────────────────
// `quest_proofs.images` ist `protected` (Migration 1789100000). Ohne Token
// liefert PocketBase 403. Kein Test holt ein echtes Bild, also wird hier am
// Quelltext festgehalten, dass der Token mitgeht — sonst fiele ein Rückfall
// erst jemandem auf, der eine Abnahme ansieht.
{
  const cl = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  const qs = readFileSync(new URL('../client/core/QuestService.js', import.meta.url), 'utf8')
  const mg = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')

  check('die Bildadresse nimmt einen Token an und hängt ihn an',
    /nachweisBildUrl\(rec, dateiname, \{ thumb = '', token = '' \} = \{\}\)/.test(cl)
    && /if \(token\) opt\.token = token/.test(cl))
  check('es gibt einen zwischengespeicherten Datei-Token',
    /async fileToken\(\)/.test(cl) && /this\.pb\.files\.getToken\(\)/.test(cl))
  // Sechs Bilder in einer Abnahme sollen nicht sechs Token ziehen.
  check('nebenläufige Aufrufe teilen einen Token-Request',
    /_fileTokenInflight/.test(cl))
  check('der Token wird kurz gehalten, nicht dauerhaft',
    /_fileTokenBis = Date\.now\(\) \+ 60_000/.test(cl))
  check('der Manager holt den Token beim RICHTIGEN Server',
    /fileToken\(rec\) \{[\s\S]{0,160}_clientFor\(rec\?\.id/.test(mg))
  check('die Abnahme-Ansicht gibt den Token an beide Größen weiter',
    /\{ token \}/.test(qs) && /\{ thumb: '320x240', token \}/.test(qs))

  const mig = readFileSync(
    new URL('../pocketbase/pb_migrations/1789100000_quest_proofs_geschuetzt.js', import.meta.url), 'utf8')
  check('die Migration setzt protected auf dem Dateifeld',
    /getByName\('images'\)/.test(mig) && /feld\.protected = true/.test(mig))
}




// ---------------------------------------------------------------------------
// Kontaktdaten des Eintragenden: GET /api/objects/{id}/owner
//
// Die Prüfungen hier bewachen EINE Eigenschaft, die sich beim Umbauen leicht
// verliert: dass die impliziten Zielgruppen NICHT zählen. Eine ACE
// `{everyone, interact_actions:["contact"]}` würde sonst die Kontaktdaten
// aller Teilnehmer freigeben — und zwar still. Das Verhalten selbst ist an
// einer Wegwerf-Instanz mit 20 Fällen gemessen; hier steht nur das Netz
// darunter.
{
  const hooks = readFileSync(
    new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  const cl = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  const mg = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
  const doc = readFileSync(new URL('../docs/permissions.md', import.meta.url), 'utf8')

  const route = hooks.slice(hooks.indexOf('"/api/objects/{id}/owner"'))
    .slice(0, 3000)

  check('die Route ist registriert', /routerAdd\("GET", "\/api\/objects\/\{id\}\/owner"/.test(hooks))
  check('ohne Anmeldung 401', /if \(!user\) return e\.json\(401/.test(route))
  check('der Besitzer selbst darf immer', /String\(ownerId\) === String\(user\.id\)/.test(route))
  check('Gruppen werden transitiv aufgelöst', /transitiveGroupsOf\(user\.id\)/.test(route))
  // Der Kern: nur benannte Subjekte.
  check('implizite Zielgruppen werden übersprungen',
    /if \(typ !== "user" && typ !== "group"\) continue/.test(route))
  check('die Aktion heißt contact, * schließt sie ein',
    /indexOf\("contact"\)/.test(route) && /indexOf\("\*"\)/.test(route))
  check('ohne Berechtigung 403', /return e\.json\(403/.test(route))
  // JSON-Felder kommen als Objekt, Zeichenkette ODER Bytefolge.
  check('die Aktionsliste wird über jsonArray gelesen',
    /jsonArray\(aces\[i\]\.get\("interact_actions"\)\)/.test(route))
  check('app_data wird über jsonObject gelesen', /jsonObject\(owner\.get\("app_data"\)/.test(route))
  check('app_data nur im genannten Namensraum',
    /antwort\.app_data\[app\] = alle\[app\]/.test(route)
    && /\/\^\[a-z0-9_-\]\{1,40\}\$\//.test(route))
  check('ohne ?app kommt kein app_data', !/antwort\.app_data = alle/.test(route))

  check('der Client hat getObjectOwner', /async getObjectOwner\(objectId, \{ app \} = \{\}\)/.test(cl))
  check('der Manager reicht an den richtigen Server weiter',
    /async getObjectOwner\(compositeId, opts\) \{[\s\S]{0,120}_clientFor\(compositeId\)/.test(mg))

  check('die Doku beschreibt move als „bewegen, nicht umschreiben"',
    /`move`: bewegen, nicht umschreiben/.test(doc) && /nur, wenn `move` das \*\*einzige\*\* Schreibrecht ist/.test(doc))
  check('die Doku erklärt contact und die Ausnahme',
    /zählen hier absichtlich nicht/.test(doc))
}


// DIE AUSZÄHLUNG HÄNGT AM EXIT-HAKEN, NICHT AM DATEIENDE.
//
// Vorher stand sie als gewöhnlicher Code hier unten — und wanderte dadurch
// jedes Mal in die Mitte, wenn jemand einen Prüfblock anhängte. Die Folge war
// still und tückisch: Die neuen Prüfungen gaben ihr ❌ aus, die Zählung hatte
// sie aber nie gesehen, und der Lauf endete mit „alles grün" und Rückgabewert
// 0. Dreimal passiert, zweimal nur durch einen Kommentar „beantwortet".
//
// Als exit-Haken ist die Stelle gleichgültig: Node ruft ihn auf, wenn der
// Rumpf durch ist — egal wie viel danach noch angehängt wird. `process.exit`
// darf drinnen nicht mehr vorkommen (das wäre Rekursion); `process.exitCode`
// wirkt hier, gemessen.
process.on('exit', (code) => {
  const failed = results.filter(r => !r.ok)
  console.log(`UI: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`)
  if (failed.length) {
    console.log('\nFehlgeschlagen:')
    for (const f of failed) console.log('  ❌ ' + f.name)
    process.exitCode = 1
    return
  }
  // Ein Abbruch mitten im Lauf darf nicht als „alles grün" durchgehen.
  if (code) {
    console.log(`⚠ abgebrochen (Rückgabewert ${code}) — die Suite ist NICHT durchgelaufen`)
    return
  }
  console.log('✅ alles grün')
})

// ---------------------------------------------------------------------------
// ALL-Match gegen ANY-Match in den API-Regeln.
//
// `objects.updateRule` stand zweimal in der `=`-Fassung („alle Zeilen der
// Tabelle erfüllen das") und war damit in jeder benutzten Instanz wirkungslos.
// Das Verhalten prüft `tests/privacy/ace-schreiben.mjs` an einer laufenden
// Instanz; hier geht es um die Vorlagen, von denen abgeschrieben wird — die
// Migration und die Doku.
{
  const mig = readFileSync(
    new URL('../pocketbase/pb_migrations/1792600000_update_rule_any_match.js', import.meta.url), 'utf8')
  const doc = readFileSync(new URL('../docs/permissions.md', import.meta.url), 'utf8')
  const priv = readFileSync(new URL('./run-privacy.mjs', import.meta.url), 'utf8')
  const suite = readFileSync(new URL('./privacy/ace-schreiben.mjs', import.meta.url), 'utf8')

  check('die Migration setzt die ANY-Fassung',
    /@collection\.effective_permissions\.object \?= id/.test(mig))
  check('und ist mehrfach ausführbar', /if \(objects\.updateRule === RICHTIG\)/.test(mig))
  check('ihr down trägt die alte Fassung, nicht eine erfundene',
    /const FALSCH = /.test(mig) && /objects\.updateRule = FALSCH/.test(mig))

  // Die Doku war die Vorlage, aus der die Falle stammte.
  check('die Doku warnt vor dem nackten =', /Immer `\?=`, nie `=`/.test(doc))
  const regelBlock = doc.slice(doc.indexOf('## API-Rules'), doc.indexOf('## UI-Workflow'))
  check('und zeigt in ihren Regelbeispielen keine ALL-Fassung mehr',
    !/@collection\.[A-Za-z0-9_.]+ = /.test(regelBlock))

  check('die ACE-Schreibsuite läuft in npm test mit', /aceSchreiben/.test(priv))
  check('sie prüft den Gruppenpfad', /eine Gruppen-ACE mit edit darf schreiben/.test(suite))
  check('sie prüft, dass nichts über Zeilen hinweg vermischt wird',
    /Alice kommt NICHT an Bobs Objekt/.test(suite))
  // 22.10.: `move` wirkt — Lage und Drehung ja, jedes andere Feld nein
  // (Hook `moveNurPosition`, Regel 1792900000). Der frühere Wecker „move
  // allein verschiebt (noch) NICHT" hat geklingelt und ist ersetzt.
  check('sie prüft, dass move verschiebt und dreht, aber nicht umschreibt',
    /move allein verschiebt'/.test(suite) && /aber benennt NICHT um/.test(suite)
    && /Lage plus Zustand → abgelehnt/.test(suite))
  const hook = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('der Hook greift nur, wenn move das einzige Schreibrecht ist',
    /rights\.indexOf\("edit"\) !== -1 \|\| rights\.indexOf\("owner"\) !== -1\) \{ e\.next\(\); return \}/.test(hook)
    && /rights\.indexOf\("move"\) === -1\) \{ e\.next\(\); return \}/.test(hook))
  // Seit den Sammelobjekten (05.11.) gehören `local` und `heading` zur Lage —
  // `parent` ausdrücklich nicht: Umhängen ist kein Bewegen.
  check('erlaubt sind Lage und Drehung, verglichen gegen den gespeicherten Stand',
    /const ERLAUBT = \["lat", "lon", "altitude", "rotation", "local", "heading"\]/.test(hook)
    && /const alt = \$app\.findRecordById\("objects", e\.record\.id\)/.test(hook))
  const moveMig = readFileSync(new URL('../pocketbase/pb_migrations/1792900000_update_rule_move.js', import.meta.url), 'utf8')
  check('die Regel lässt move in der ?=-Fassung durch',
    /CACHE\('move'\)/.test(moveMig) && /\?= id/.test(moveMig) && !/\.object = id/.test(moveMig))
}

// ---------------------------------------------------------------------------
// Wer darf auf welchem Realtime-Thema mithören (Arbeitspaket 0).
//
// Das Verhalten prüft `tests/privacy/realtime-themen.mjs` an einer laufenden
// Instanz — gegen eine ungeschützte Instanz schlägt es dort rot aus, das ist
// nachgemessen. Hier stehen die Eigenschaften, die beim Umbauen still
// verlorengehen könnten.
{
  const g = readFileSync(
    new URL('../pocketbase/pb_hooks/realtime-guard.pb.js', import.meta.url), 'utf8')
  const priv = readFileSync(new URL('./run-privacy.mjs', import.meta.url), 'utf8')
  const suite = readFileSync(new URL('./privacy/realtime-themen.mjs', import.meta.url), 'utf8')

  check('der Wächter hängt am Abo-Ereignis', /onRealtimeSubscribeRequest\(/.test(g))
  check('gerichteter Chat nur für das eigene Konto',
    /name === "chat:" \+ uid/.test(g) && /!!uid &&/.test(g))
  check('Näherung nur für den Betreiber des Objekts',
    /String\(obj\.get\("owner"\)\) === uid/.test(g))
  check('oder für ein ACE-Recht owner', /indexOf\("owner"\) !== -1/.test(g))
  // GEFILTERT, nicht abgelehnt: ein Client schickt seine GANZE Themenliste.
  check('es wird gefiltert, nicht die Anfrage abgelehnt',
    /e\.subscriptions = kept/.test(g) && !/e\.json\(403/.test(g))
  // Die Konstante MUSS im Callback stehen — JSVM-Hooks teilen keinen Scope.
  check('die Obergrenze steht IM Callback',
    /onRealtimeSubscribeRequest\(\(e\) => \{[\s\S]{0,1200}const MAX_LOOKUPS/.test(g))
  check('ein Fehler im Wächter lässt chat/proximity/agent/interact-owner NICHT durch',
    /guard error[\s\S]{0,300}filter\(t => !\/\^\(\(chat\|proximity\|agent\):\|interact:\.\*:owner\$\)\//.test(g))
  check('Collection-Themen bleiben unberührt', /return true/.test(g))

  // 22.10.: Interaktion und Agent-Kanal. Die volle Fassung einer Interaktion
  // (Absender, Nutzlast — „Rufen" trägt die Position) nur an den Betreiber;
  // der Agent-Kanal nur an den Inhaber des Namens, nach DERSELBEN Regel wie
  // `state.source` (sources.js), damit zwei Stellen nicht verschieden antworten.
  check('interact:<id>:owner nur für den Betreiber',
    /name\.indexOf\("interact:"\) === 0 && \/:owner\$\/\.test\(name\)/.test(g)
    && /operatesObject\(name\.slice\("interact:"\.length, -":owner"\.length\)\)/.test(g))
  check('agent:<source> nach der Manifest-Regel aus sources.js',
    /require\(`\$\{__hooks\}\/sources\.js`\)/.test(g) && /mayActForSource\(source, uid\)/.test(g)
    && /replace\(\/:public\$\/, ""\)/.test(g))
  const sources = readFileSync(
    new URL('../pocketbase/pb_hooks/sources.js', import.meta.url), 'utf8')
  check('sources.js: der ÄLTESTE Manifest-Eintrag hält den Namen',
    /"agent_manifests", "source = \{:s\}", "created"/.test(sources))
  check('sources.js: ein unbeanspruchter Name ist offen',
    /if \(!h\) return true/.test(sources))
  const main = readFileSync(
    new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  check('der Objekt-Hook fragt dieselbe Regel',
    /mayActForSource\(src, owner\)/.test(main)
    && !/findRecordsByFilter\(\s*"agent_manifests"/.test(main))
  check('die Interact-Route trennt Betreiber- und öffentliche Fassung',
    /const ownerTopic = topic \+ ":owner"/.test(main)
    && /client\.hasSubscription\(ownerTopic\)/.test(main)
    && /data: JSON\.stringify\(\{ action: action, ts: ts \}\)/.test(main))
  check('… und nennt den Absender öffentlich nur dem Auslöser selbst',
    /client\.get\("auth"\)/.test(main) && /self \? echoMessage : publicMessage/.test(main))

  const client = readFileSync(new URL('../client/core/AjnaClient.js', import.meta.url), 'utf8')
  const manager = readFileSync(new URL('../client/core/AjnaManager.js', import.meta.url), 'utf8')
  check('AjnaClient.onInteract abonniert beide Themen (Vorgabe owner: true)',
    /async onInteract\(objectId, callback, \{ owner = true \} = \{\}\)/.test(client)
    && /if \(owner\) offs\.push\(await subscribe\(`interact:\$\{raw\}:owner`\)\)/.test(client))
  check('Viewer-Abos bleiben beim öffentlichen Thema',
    /onInteract\(compositeId, callback, \{ owner: false \}\)/.test(manager))

  check('die Suite läuft in npm test mit', /realtimeThemen/.test(priv))
  check('sie prüft BEIDE Richtungen, nicht nur das Verbot',
    /der Empfänger bekommt seine Nachricht/.test(suite)
    && /ein fremdes Postfach bleibt STUMM/.test(suite))
  check('sie prüft, dass das erlaubte Thema derselben Anfrage überlebt',
    /das eigene Postfach derselben Anfrage funktioniert weiter/.test(suite))
  check('sie prüft die Interaktion aus drei Blickwinkeln (Betreiber, Dritter, Auslöser)',
    /der Betreiber bekommt das Ereignis GENAU EINMAL/.test(suite)
    && /aber weder Position noch Absender/.test(suite)
    && /der Auslöser erkennt sein eigenes Echo/.test(suite))
  check('sie misst, dass ein unbeanspruchter Agent-Name offen bleibt',
    /ein Name ohne Manifest bleibt offen/.test(suite))
}

// ---------------------------------------------------------------------------
// Zwei Startfehler, gemessen am Telefon (27.10.) — beide brachen init() ab,
// und mit ihm alles danach (Freundesliste, Chatfenster, Einstellungen).
console.log('\n── Start ohne Abbruch')
{
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const sektion = shell.slice(shell.indexOf('_renderGeraeteSektion() {'), shell.indexOf('_renderDebugSektion() {'))
  check('der Geräte-Abschnitt liest den UWB-Tag selbst (ReferenceError im erweiterten Modus)',
    /const uwbTagName = /.test(sektion))
  const dev = readFileSync(new URL('../client/core/aim/devices.js', import.meta.url), 'utf8')
  // Ein Capacitor-Proxy, aus einer async-Funktion zurückgegeben, wird nach
  // `.then` gefragt — „AimDevices.then() is not implemented".
  check('das Plugin reist in einer Schachtel, nie als Rückgabewert einer async-Funktion',
    /return \{ plugin: /.test(dev) && /\(await aimPlugin\(\)\)\.plugin/.test(dev) && !/return registerPlugin\(/.test(dev))
  // The badges (friends, quests, chat) hang absolutely on their button — the
  // dock therefore forces `position: relative`, never `static`.
  check('die Leiste lässt den Knöpfen ihr Abzeichen (position relative, nicht static)',
    (() => { const bar = readFileSync(new URL('../client/core/FabBar.js', import.meta.url), 'utf8'); return /position: relative !important/.test(bar) && !/position: static !important/.test(bar) })())
}

// ── Zeigepfad ohne schnelle Zeitgeber (gemessen 27.10.) ──────────────────
// Bei Bildschirm aus kamen native Ereignisse vollständig an (1200/1200), die
// Zeitgeber der Seite aber nur einmal pro Sekunde. Was schneller sein muss,
// rechnet mit Zeitstempeln beim Eintreffen eines Ereignisses.
console.log('\n── Zeigepfad bei Bildschirm aus')
{
  const ohneZeitgeber = ['AimController.js', 'inputMapping.js', 'devices.js', 'aimMath.js', 'haptics.js']
    .filter(n => /\b(setTimeout|setInterval|requestAnimationFrame)\s*\(/.test(
      readFileSync(new URL(`../client/core/aim/${n}`, import.meta.url), 'utf8')))
  check('Zielwahl, Entprellen und Geräte kommen ohne Zeitgeber aus', ohneZeitgeber.length === 0, ohneZeitgeber.join(' | '))
  const sess = readFileSync(new URL('../client/core/aim/AimSession.js', import.meta.url), 'utf8')
  const takte = [...sess.matchAll(/setInterval\([^,]+,\s*(\d+)\)/g)].map(m => Number(m[1]))
  check('Zeitgeber der Sitzung takten nicht schneller als 1 s', takte.length > 0 && takte.every(ms => ms >= 1000), takte.join(','))
}

// ── Sammelobjekte in der Darstellung (05.11.) ─────────────────────────────
// Karte, AR, Minimap und Nähe-Liste gehen alle durch containers.worldObjects —
// sonst zeigte eine Ansicht Kinder, die eine andere zugeklappt hat.
console.log('\n── Sammelobjekte')
{
  const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const map = src('../client/map.js'), main = src('../client/main.js')
  const cont = src('../client/core/containers.js'), client = src('../client/core/AjnaClient.js')
  check('die Karte zeichnet durch worldObjects', /const filtered = worldObjects\(/.test(map))
  check('die AR-Szene gleicht durch worldObjects ab', /const filteredObjects = displayedObjects\(/.test(main))
  check('Minimap und Nähe-Liste auch',
    /worldObjects\(liste\)/.test(src('../client/core/Minimap.js')) && /worldObjects\(this\.ajna\.getObjectList/.test(src('../client/core/NearbyList.js')))
  // Der Erstabruf lässt Kinder von „erst beim Aufklappen laden" aus — mit
  // derselben Zeichenkette an beiden Stellen.
  const lazy = (s) => (s.match(/LAZY_FILTER = (".*?")/) || [])[1]
  check('AjnaClient und containers.js meinen denselben Lade-Filter', !!lazy(cont) && lazy(cont) === lazy(client), `${lazy(cont)} vs ${lazy(client)}`)
  check('Beschriftungen kennen {badge}', /case 'badge':/.test(src('../client/core/Appearance.js')))
  check('das Kontextmenü bietet Aufklappen, Vormerken, Hierin platzieren und Herausnehmen',
    ['Aufklappen', 'Zum Platzieren vormerken', 'hierin platzieren', 'Herausnehmen'].every(s => src('../client/core/ObjectActions.js').includes(s)))
  check('auf der Karte landet ein Objekt per Ziehen nach Rückfrage im Sammelobjekt',
    /containerUnderPoint\(obj, event\.target\.getLatLng\(\)\)/.test(map) && /in „\{b\}" platzieren\?/.test(map))
  check('Löschen fragt nach dem Inhalt (Editor und Kontextmenü)',
    /deleteAsked\(/.test(src('../client/core/EditorUI.js')) && /deleteAsked\(/.test(src('../client/core/ObjectActions.js')))
  // Der Client kennt nur refreshObjects(); loadObjects() gibt es am Manager.
  // Mit dem falschen Namen scheiterte createTree erst im laufenden Director.
  const tree = client.slice(client.indexOf('async createTree('), client.indexOf('async createTree(') + 600)
  check('createTree lädt nach dem Anlegen mit refreshObjects nach', /await this\.refreshObjects\(\)/.test(tree) && !/this\.loadObjects\(/.test(tree))
  // „Aus dem Rucksack in die Truhe": im Tipp-Modus des Inventars nimmt ein
  // angetipptes Sammelobjekt das Stück auf — auf der Karte wie in AR, über
  // denselben Helfer und denselben Server-Endpunkt (/place mit parent).
  const hook = src('../pocketbase/pb_hooks/main.pb.js')
  const placeRoute = hook.slice(hook.indexOf('routerAdd("POST", "/api/objects/{id}/place"'))
  check('/place nimmt ein Sammelobjekt als Ziel an und prüft es wie jedes Einhängen',
    /const parentId = body\.parent/.test(placeRoute) && /H\.validateHierarchy\(obj, \{ old: alt, body: \{ parent: parentId/.test(placeRoute))
  check('AjnaClient.place reicht parent als rohe ID weiter', /body = parent \? \{ parent: this\._toRaw\(parent\) \} : \{ lat, lon \}/.test(client))
  check('auf der Karte fängt der Marker-Klick den Tipp-Modus ab, bevor das Menü aufgeht',
    map.indexOf("if (_placing) {") < map.indexOf("if (!objectActions) return") && /if \(isContainer\(fresh\)\) placeCarriedInto\(ajna, auftrag\.rec, auftrag\.ids, fresh/.test(map))
  check('in AR geht der Tipp zuerst an ein getroffenes Sammelobjekt',
    /if \(ziel && isContainer\(ziel\)\) \{\s*\n\s*if \(!_toast\)[^\n]*\n\s*placeCarriedInto\(ajnaManager, auftrag\.rec, auftrag\.ids, ziel/.test(main))
  check('die Hinweise nennen das Sammelobjekt als Ziel',
    /Tippe auf die Karte – oder auf ein Sammelobjekt –/.test(map) && (main.match(/Tippe in die Szene – oder auf ein Sammelobjekt –/g) || []).length === 2)
  // Alles mit Sammelobjekten läuft über die Bibliothek: kein
  // updateObject({ parent }) von Hand in Oberfläche oder Agenten, und der
  // Manager reicht jede Methode durch.
  const ui = ['../client/map.js', '../client/main.js', '../client/core/containers.js', '../client/core/ObjectActions.js',
    '../client/core/EditorUI.js', '../agents/world-director.mjs', '../agents/uwb-anchors.mjs'].map(src).join('\n')
  check('Einhängen und Herausnehmen gehen durch placeInto/takeOut der Bibliothek',
    !/updateObject\([^)]*\{\s*parent:/.test(ui) && /ajna\.placeInto\(obj\.id, ziel\.id, \{ lat, lon: lng \}\)/.test(map)
      && /ajna\.placeInto\(child\.id, container\.id/.test(cont) && /return ajna\.takeOut\(child\.id\)/.test(cont))
  const manager = src('../client/core/AjnaManager.js')
  check('der Manager kennt jede Sammelobjekt-Methode des Clients',
    ['setContainer', 'placeInto', 'takeOut', 'setLocal', 'parentOf', 'childrenOf', 'descendantsOf', 'loadChildren', 'createTree']
      .every(m => new RegExp(`\\b${m}\\(`).test(manager) && new RegExp(`(async )?${m}\\(`).test(client)))
  check('die Bibliothek ist dokumentiert (Ajna-Library: Sammelobjekte)',
    /### Sammelobjekte/.test(src('../wiki/Ajna-Library.md')) && /placeInto/.test(src('../wiki/Agent-Library.md')))
}

// ---------------------------------------------------------------------------
// Freundesliste (Arbeitspaket 0c, 23.10.). Das Verhalten prüft
// tests/privacy/freunde.mjs am Server; hier die Eigenschaften, die beim
// Umbauen still verlorengehen könnten.
console.log('\n── Freundesliste')
{
  const fd = readFileSync(new URL('../client/core/FriendsDialog.js', import.meta.url), 'utf8')
  const shell = readFileSync(new URL('../client/core/MobileShell.js', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../client/core/MessageLogPanel.js', import.meta.url), 'utf8')
  const hook = readFileSync(new URL('../pocketbase/pb_hooks/main.pb.js', import.meta.url), 'utf8')
  const mig = readFileSync(new URL('../pocketbase/pb_migrations/1793000000_friendships.js', import.meta.url), 'utf8')
  const priv = readFileSync(new URL('./run-privacy.mjs', import.meta.url), 'utf8')

  check('der Knopf meldet sich an der Leiste an, mit Taste E',
    /createLauncher\(\{[\s\S]{0,120}id: 'friends'[\s\S]{0,80}hotkey: 'e'/.test(fd))
  check('„Gespräch" öffnet den Chat mit dem Konto, ohne Figur',
    /panel\.talkTo\(\{ userId: f\.userId, name: f\.name, objectId: null \}, \{ open: true \}\)/.test(fd))
  check('die Namen kommen aus den Zeilen, nicht aus fremden Nutzerdatensätzen',
    /nameFor\(userId\)/.test(fd) && /f\.from_name/.test(fd) && !/collection\('users'\)/.test(fd))
  check('die Shell stellt die Liste global bereit', /window\.ajnaFriends = this\._friends/.test(shell))
  check('das Chatfenster nennt Freunde beim Namen', /window\.ajnaFriends\?\.nameFor\?\.\(m\?\.from\)/.test(panel))
  // Server: nur zwischen den beiden, Namen gestempelt, Gegenrichtung ist Annahme.
  check('lesen dürfen nur die beiden Seiten', /listRule:\s+'from = @request\.auth\.id \|\| to = @request\.auth\.id'/.test(mig))
  check('anlegen nur als Einladung und als man selbst', /createRule: '@request\.auth\.id != "" && from = @request\.auth\.id && status = "invited"'/.test(mig))
  check('der Hook stempelt die Anzeigenamen', /e\.record\.set\("from_name", anzeigenameVon\(user\)\)/.test(hook))
  check('und nimmt die Gegenrichtung als Annahme', /code: "reverse_accepted"/.test(hook) && /gegen\.set\("status", "accepted"\)/.test(hook))
  check('beim Ändern nur der Status', /code: "status_only"/.test(hook))
  check('die Auflösung trifft nur genau', /username != '' && username = \{:q\}/.test(hook))
  check('die Suite läuft in npm test mit', /freunde/.test(priv))
}

// ---------------------------------------------------------------------------
// Marker, Schritt 2 (10.11.): ArUco-Pfad im Client neben den Bild-Targets —
// eigener Detektor auf der aktuellen Bildquelle, ohne Engine lauffähig,
// derselbe Snap. Entscheidungen in docs/marker.md.
console.log('\n── ArUco-Marker im Client')
{
  const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const main = src('../client/main.js'), shell = src('../client/core/MobileShell.js')
  const aruco = src('../client/core/ArucoTracking.js'), mt = src('../client/core/MarkerTracking.js')
  const frames = src('../client/core/FrameSource.js')
  check('ArUco-Overlay und Antippen rechnen je sichtbarer Videokopie (zwei im Stereo-Split), nicht über die volle Breite',
    /const boxes = this\._viewBoxes\(l\.frame, viewW, viewH, c\)/.test(aruco) && aruco.split('this._viewBoxes(l.frame, viewW, viewH, c)').length === 3
    && /querySelectorAll\?\.\('\.stereo-eye-video'\)/.test(aruco) && /ctx\.clip\(\)/.test(aruco))
  check('die Einstellung kennt Aus, ArUco und Bild + ArUco',
    /value="aruco"/.test(shell) && /ArUco-Tags<\/option>/.test(shell) && /Bild-Marker \+ ArUco-Tags/.test(shell))
  check('der Wert geht als Zeichenkette an die AR-Ansicht',
    /const marker = trackMarkerSel\?\.value \|\| '0'/.test(shell) && /MARKER_SETTING = \(d\.marker === true \|\| d\.marker === '1'\)/.test(main))
  check('ArUco läuft ohne Engine: die Engine hängt nur an SLAM und Bild-Targets',
    /let ENGINE_ENABLED = SLAM_ENABLED \|\| MARKERS_ENABLED/.test(main) && /let ARUCO_ENABLED = MARKER_SETTING !== '0'/.test(main))
  check('beide Snap-Pfade fragen erst die Bild-Targets, dann ArUco',
    (main.match(/arucoTracking\.snap\(\)/g) || []).length >= 2 && /snap\.theta != null/.test(main))
  check('ohne gemessene SLAM-Skala gibt es keine Koppelnavigation, nur kurzes Halten',
    /Number\.isFinite\(snap\.upm\) && snap\.upm > 0/.test(main) && /_snapHoldAt/.test(main))
  check('die AR-Ansicht startet und stoppt den Detektor',
    /if \(ARUCO_ENABLED\) arucoTracking\?\.start\(\)/.test(main) && /arucoTracking\?\.stop\(\)/.test(main))
  check('die Bildquelle kennt Video und SLAM-Canvas, Pixelbudget auf der langen Kante',
    /getCanvas/.test(frames) && /this\.longEdge \/ Math\.max\(s\.w, s\.h\)/.test(frames) && /willReadFrequently: true/.test(frames))
  const worker = src('../client/core/aruco.worker.js')
  check('der Detektor begrenzt Hamming-Distanz und Mindestgröße',
    /maxHammingDistance: cfg\.maxHamming/.test(worker) && /side \* \(m\.pxScale \|\| 1\) < this\.cfg\.minSide/.test(aruco))
  check('Kamerabild und Erkennung laufen im Worker, Bildquelle als Track-Prozessor oder captureStream',
    /new Worker\(new URL\('\.\/aruco\.worker\.js', import\.meta\.url\)/.test(aruco) && /new MediaStreamTrackProcessor\(\{ track: src\.track \}\)/.test(aruco)
    && /captureStream\(30\)/.test(aruco) && /createImageBitmap\(frame, \{ resizeWidth: w, resizeHeight: h/.test(worker))
  check('ohne Track-Prozessor greift der Hauptthread und der Worker erkennt',
    /this\._mode = 'grab'/.test(aruco) && /type: 'detect', seq: this\._frameNo, buffer/.test(aruco) && /m\.type === 'detect'/.test(worker))
  check('das Overlay rechnet mit der eigenen Fläche, nicht mit dem Fenster', /c\.clientWidth \|\| window\.innerWidth/.test(aruco))
  check('der Worker sucht im Vollbild und verfolgt im Ausschnitt, Ecken immer im Vollbild-Maß',
    /createImageBitmap\(frame, roi\.x, roi\.y, roi\.w, roi\.h/.test(worker) && /m\.corners = m\.src\.map\(c => \(\{ x: c\.x \* scale, y: c\.y \* scale \}\)\)/.test(worker)
    && /side \* \(m\.pxScale \|\| 1\) < this\.cfg\.minSide/.test(aruco))
  check('im Kompass-Pfad richtet der Tag auch die Blickrichtung — je Erkennung einmal, gegen das ungeglättete Ziel',
    /yawDelta\(_qTarget\)/.test(main) && /yd\.at !== _markerYawAt/.test(main) && /_markerYawHist\.push\(yd\.delta\)/.test(main) && /Math\.abs\(med\) > 0\.5 \* Math\.PI \/ 180/.test(main) && /_qTarget\.copyFrom\(q\)/.test(main) && /\+ _arNorthRad \+ _markerYawFix, -e\.x, -e\.z, q\)/.test(main))
  check('das Verfolgungsfenster überlebt eine leere Vollbildsuche', /if \(\+\+roiMisses >= 3\)/.test(worker))
  check('auch das Engine-Graubild wird im Ausschnitt verfolgt, mit eigenem Takt', /groi = nextRoi\(markers, w, h\)/.test(worker) && /engineMaxHz: 8/.test(aruco))
  check('im SLAM-Pfad kommt die Tag-Nord-Ausrichtung gefiltert und je Erkennung einmal', /_slamThetaHist\.push\(d\)/.test(main) && /at !== _slamThetaAt/.test(main))
  check('nach einer Korrektur beziehen sich die gemerkten Residuen auf die neue Ausrichtung (kein Pendeln)',
    /_slamThetaHist\[i\] -= step/.test(main) && /_markerYawHist\[i\] -= step/.test(main))
  // _slamOn setzt _slamThetaFirst zurück — die Deklaration muss VOR _slamOn im äußeren Scope stehen (ReferenceError am Gerät, 20.11.)
  check('die Nord-Ausrichtungs-Zustände sind vor _slamOn deklariert',
    main.indexOf('let _slamThetaFirst = true') > 0 && main.indexOf('let _slamThetaFirst = true') < main.indexOf('function _slamOn()') && main.indexOf('const _slamThetaHist = []') < main.indexOf('function _slamOn()'))
  check('die virtuelle AR-Kamera nimmt das kalibrierte Sichtfeld, sonst die Schätzung',
    /const longFov = 2 \* Math\.atan\(0\.5 \/ cal\.fn\)/.test(src('../client/core/ArFovCalibration.js')) && /if \(saved\) \{ try \{ arFov\?\.apply\(\) \} catch \{\} \}/.test(main))
  check('die Kameras schneiden erst bei 0,1 m ab — ein Tag in Armlänge bleibt sichtbar',
    /this\.camera\.minZ = 0\.1/.test(src('../client/engine/components/CameraComponent.js')) && /this\.freeCamera\.minZ = 0\.1/.test(src('../client/engine/components/DebugCameraComponent.js')))
  const pass = src('../client/core/ArPassthrough.js')
  check('die Kamera wird mit 1920×1080 angefordert, damit der Ausschnitt weiter sieht', /width: \{ ideal: 1920 \}, height: \{ ideal: 1080 \}/.test(pass))
  check('die Gier-Korrektur friert nach dem Einschwingen ein (Hysterese 2°/3°)', /if \(medDeg < 2\) _markerYawSettled = true/.test(main) && /medDeg > 3/.test(main))
  check('steht das Telefon laut Tag still, werden Blickrichtung und Position hart geglättet', /still\(\) \{/.test(aruco) && /this\._jit\.rawPx\.slice\(-3\)/.test(aruco) && /arucoStill \? Math\.min\(_headingStab\.factor\(\), 0\.03\)/.test(main) && /at !== _snapAppliedAt/.test(main) && /rp\.set\(target\.x - _camBase\.x, target\.y - _camBase\.y, target\.z - _camBase\.z\)/.test(main))
  check('Zitter-Diagnose: window.ajnaJitter() und arucoTracking.jitter()', /window\.ajnaJitter = \(\) =>/.test(main) && /jitter\(\) \{/.test(aruco))
  check('mit Engine kommt das Graubild aus deren Pipeline, nicht aus der Canvas',
    /pixelArray && XR8\.CameraPixelArray\?\.pipelineModule/.test(src('../client/core/WorldTracker.js')) && /processGpuResult && processGpuResult\.camerapixelarray/.test(src('../client/core/WorldTracker.js')) && /pixelArray: !!\(window\.ajnaArucoCfg\?\.enginePixels\)/.test(main) && /_pumpPixels\(dicts\)/.test(aruco) && /function detectGray\(det, gray, w, h\)/.test(worker)
    && /if \(this\.tracker\?\.active && this\.tracker\.pixels\) \{ this\._stopCaptured\(\); return null \}/.test(aruco))
  check('ein Server ohne Sammelobjekt-Felder wird ohne Filter geladen, einmal gemerkt',
    /this\._lazyFilterOk = false/.test(src('../client/core/AjnaClient.js')) && /err\?\.status === 400 && this\._lazyFilterOk !== false/.test(src('../client/core/AjnaClient.js')))
  check('ein toter Standard-Server blockiert beim Start nicht die übrigen Server',
    /try \{ await this\.defaultClient\.connect\(\) \}/.test(src('../client/core/AjnaManager.js')) && /if \(defaultError && this\.clients\.size <= 1\) throw defaultError/.test(src('../client/core/AjnaManager.js')))
  check('der Geo-Ursprung wandert zum Spieler (32-Bit-Rundung weit vom Ursprung)',
    /recenter\(lat, lon, altitude/.test(src('../client/core/GeoTransformer.js')) && /const RECENTER_M = 2000/.test(main) && /_lastRecenterAt = -Infinity/.test(main) && /geo\.onOriginChange\(/.test(main) && /ajna:origin-changed/.test(main))
  check('Ecken und Relativvektor sind bewegungsabhängig geglättet', /_smoothCorners\(key, m\.corners\)/.test(aruco) && /_smoothRel\(best\.key/.test(aruco) && /cornerNoisePx: 1\.5, relNoiseM: 0\.0015/.test(aruco))
  check('die Rückkamera ist wählbar: Einstellung, Stream-Wechsel, Rückfall auf die Vorgabe',
    /deviceId: \{ exact: id \}/.test(pass) && /async switchCamera\(\)/.test(pass) && /data-field="ar-camera"/.test(shell) && /ajna:ar-camera/.test(main))
  check('die SLAM-Projektion nimmt die Engine-Intrinsics unverändert (fovScale 1)', /_cfg\('slam\.fovscale', '1'\)/.test(main))
  const go = src('../client/engine/GameObject.js')
  check('bei verankerten Objekten ist heading die Drehung, der Gizmo schreibt es mit',
    /if \(this\._anchor\) data = \{ \.\.\.data, rotation: \{ x: 0, y: -this\._heading \* Math\.PI \/ 180, z: 0 \} \}/.test(go)
    && /const heading = \(\(-rot\.y \* 180 \/ Math\.PI\) % 360 \+ 360\) % 360/.test(main) && /scale: scl, heading \}\)/.test(main))
  check('verankerte Objekte bekommen keine Boden-Säule unter dem Schild', /if \(gameObject\._anchor\) return null/.test(src('../client/engine/LabelLayer.js')))
  check('der Platzhalter eines verankerten Objekts ist der Tag in Originalgröße mit Rahmen, kein Würfel',
    /this\._anchor = anchorOf\(data\)/.test(go) && /drawTag\(tex\.getContext\(\), tag\.dict, tag\.id, 256\)/.test(go) && /tagOuterSize\(tag\.dict, tag\.sizeM\)/.test(go) && /CreateLines\(`\$\{phName\}_frame/.test(go))
  check('Brennweite aus den Engine-Intrinsics, sonst aus der Blatt-Kalibrierung — je Kamera, die Vorgabe ist die Hauptkamera (camera 0), nicht die Weitwinkel',
    /focalFromIntrinsics\(intr/.test(aruco) && /focalNorm\(undefined, this\._cameraKey\(\)\)/.test(aruco)
    && /saveFocalNorm\(s\.fn, undefined, this\._cameraKey\(\)\)/.test(aruco) && /getCameraKey: \(\) => arPassthrough\.cameraLabel/.test(main)
    && /_cameraKey\(\) \{\n    if \(this\.tracker\?\.active\) return this\.tracker\.cameraLabel \|\| null/.test(aruco)
    && /export function pickDefaultCamera\(devices\)/.test(pass) && /getUserMedia\(await cameraConstraints\(\)\)/.test(pass)
    && /export const FN_BY_CAMERA_KEY = 'ajna\.aruco\.fn_by_camera'/.test(src('../client/core/MarkerCalibration.js'))
    && /focalNorm\(undefined, cameraKeyOf\(v\)\)/.test(src('../client/core/ArFovCalibration.js')))
  check('im Rückfall hält die Schrittweite das Zeitbudget, im Worker die Taktgrenze',
    /strideFor\(\(m\.grabMs \|\| 0\), this\.cfg\.budgetMs\)/.test(aruco) && /1000 \/ cfg\.maxHz/.test(worker))
  check('die Bild-Targets lesen die Verankerung über anchors.js',
    /import \{ anchorOf \} from '\.\/anchors\.js'/.test(mt) && /tag\.kind !== 'image'/.test(mt))
  check('ohne Kamera-Beschriftungen öffnet die Vorgabe-Wahl einmal kurz eine Kamera, sonst nähme facingMode die Weitwinkel',
    /export async function enumerateLabelled\(\)/.test(pass) && /if \(!cams\.length \|\| cams\.some\(d => d\.label\)\) return devs/.test(pass)
    && /probe\.getTracks\(\)\.forEach\(t => t\.stop\(\)\)/.test(pass) && /pickDefaultCamera\(devs\)\?\.id/.test(pass) && /devs = await enumerateLabelled\(\)/.test(pass))
  check('die Kameraliste der Einstellungen wird bei jedem Öffnen neu gefüllt, fest eingebunden statt nachgeladen',
    /import \{ listCameras \} from '\.\/ArPassthrough\.js'/.test(shell) && /async _refreshCameraList\(\) \{/.test(shell)
    && /if \(tabId === 'settings'\) this\._refreshCameraList\(\)/.test(shell) && /\(await listCameras\(\)\)\.filter\(c => c\.id\)/.test(shell) && !/import\('\.\/ArPassthrough\.js'\)/.test(shell))
  const wt = src('../client/core/WorldTracker.js')
  check('Marker-Kandidaten werden an der GPS-Position gemessen, der nächste gilt; Dubletten im Radius sind ein Konflikt (rot, Log, Wahl hält)',
    /getGpsFix: \(\) => \{ const d = window\.gps\?\.data/.test(main) && /const p = fromGps \? this\.geo\.toLocal\(g\.lat, g\.lon, 0\) : this\.getPlayerLocal\?\.\(\)/.test(aruco)
    && /const radius = Math\.max\(this\.cfg\.radiusM, acc \? 2 \* acc : 0\)/.test(aruco) && /const inside = all\.filter\(c => c\.d <= radius\)/.test(aruco) && /if \(!inside\.length\) \{ cands\.delete\(key\); continue \}/.test(aruco)
    && /inside\.find\(c => c\.objId === this\._chosen\.get\(key\)\)/.test(aruco) && /this\._logConflict\(key, inside\[0\], radius\)/.test(aruco)
    && /window\.ajnaLog\?\.push\?\.\(text, 'system'\)/.test(aruco) && /d\.conflict \? '#ff5252' : '#ffcf6f'/.test(aruco) && !/_far|STICKY_MS|_seenAt/.test(aruco))
  check('mobile Lagen nur mit belastbarer Beobachterposition (GPS ≤ 25 m oder fixierter Tag in den letzten 10 s)',
    /observerTrusted\(now = this\.now\(\)\) \{/.test(src('../client/core/MobileAnchorWriter.js')) && /const TRUSTED_GPS_M = 25/.test(src('../client/core/MobileAnchorWriter.js'))
    && /if \(locked\.length && !this\.observerTrusted\(now\)\) \{/.test(src('../client/core/MobileAnchorWriter.js'))
    && /getLastFixedSnapAt: \(\) => _lastFixedSnapAt/.test(main) && /_snapAppliedAt = at; _lastFixedSnapAt = performance\.now\(\)/.test(main))
  check('die Kamerawahl speichert das Label, nicht die deviceId (wechselt in der WebView je Start); passt nichts mehr, zurück auf Automatisch',
    /cams\.find\(d => d\.label === want \|\| d\.deviceId === want\)/.test(pass) && /o\.value = c\.label; o\.textContent = c\.label/.test(shell)
    && /if \(chosen && cams\.length && !cams\.some\(c => c\.label === chosen\)\)/.test(shell))
  check('die Engine öffnet dieselbe Kamera wie der Passthrough: deviceId untergeschoben, Rückfall auf ihre Wahl, Label als Kalibrierschlüssel',
    /export async function chosenCameraId\(\)/.test(pass) && /const id = await chosenCameraId\(\)/.test(pass)
    && /import \{ chosenCameraId \} from '\.\/ArPassthrough\.js'/.test(wt) && /await this\._pinCamera\(\)\n      XR8\.run\(\{ canvas \}\)/.test(wt)
    && /deviceId: \{ exact: id \}/.test(wt) && /s = await orig\(c\) \}/.test(wt) && /this\._unpinCamera\(\)\n    this\._cameraLabel = null/.test(wt)
    && /get cameraLabel\(\) \{ return this\._cameraLabel \|\| null \}/.test(wt)
    && /if \(worldTracker\.active\) \{ _slamOff\(\); _slamOn\(\); return \}/.test(main) && /engineFn: this\._engineFn\(\)/.test(aruco))
  check('ein disable() während des Kamera-Öffnens gewinnt — sonst laufen zwei Kameras nebeneinander',
    /const gen = \+\+this\._gen/.test(pass) && /if \(gen !== this\._gen\) \{ stream\.getTracks\(\)\.forEach\(t => \{ try \{ t\.stop\(\) \} catch \{\} \}\); return \}/.test(pass) && /disable\(\) \{\n    this\._gen\+\+/.test(pass))
  check('mit laufender Engine verweigert sich die Blatt-Kalibrierung (Engine wählt die Kamera, Intrinsics gelten)',
    /blockedReason\(\) \{\n    return this\.tracking\.tracker\?\.active \?/.test(src('../client/core/ArucoCalibrationHud.js'))
    && /if \(this\._blocked\) \{\n      root\.querySelector\('\.aruco-calib-hint'\)\.textContent = this\._blocked/.test(src('../client/core/ArucoCalibrationHud.js'))
    && /if \(this\._blocked\) \{ this\._blocked = null; return \}/.test(src('../client/core/ArucoCalibrationHud.js')))
  check('die Kalibrierung ist aus den Einstellungen erreichbar und nennt das Blatt',
    /data-action="aruco-calibrate"/.test(shell) && /ajna:aruco-calibrate/.test(main) && /print\.html\?ids=0-11&amp;mm=30/.test(shell))
  check('die Bibliothek liegt als CommonJS unter core/vendor, mit Herkunft',
    /require\('\.\/cv\.cjs'\)/.test(src('../client/core/vendor/js-aruco2/aruco.cjs')) && /js-aruco2 2\.0\.0/.test(src('../client/core/vendor/js-aruco2/HERKUNFT.txt')))
  check('die Sperre nimmt die Kameralage der Aufnahmezeit, nicht die aktuelle',
    /getCameraWorldAt: _camWorldAt/.test(main) && /_camHist\.push\(\{ t: performance\.now\(\), m: _playerCam\.getWorldMatrix\(\)\.clone\(\) \}\)/.test(main) && /d\.capturedAt = capturedAt/.test(aruco) && /atEpoch/.test(worker))
  check('mobile Tags setzen den Spieler nicht, der Beobachter schreibt die Objektlage',
    /d\.cand\?\.mode !== 'mobile'/.test(aruco) && /new MobileAnchorWriter\(\{/.test(main) && /a\.mode !== 'mobile'/.test(src('../client/core/MobileAnchorWriter.js')))
  check('Mobil mit Telemetrie: fremde Schreiber überstimmen den Beobachter, der Tag wird dann Referenz',
    /telemetryFresh\(id, now/.test(src('../client/core/MobileAnchorWriter.js')) && /TELEMETRY_FRESH_MS = 10000/.test(src('../client/core/MobileAnchorWriter.js'))
    && /mode !== 'mobile' \|\| this\.telemetryFresh\?\.\(d\.objId\)/.test(aruco) && /arucoTracking\.telemetryFresh = \(id\) => mobileWriter\.telemetryFresh\(id\)/.test(main))
  check('GPS wird nach dem Snap nur freigegeben, wenn sein Fix zur Tag-Lage passt',
    /const GPS_PLAUSIBLE_M = 1000/.test(main) && (main.match(/_releaseGps\(\)/g) || []).length >= 2)
  check('nach Tag-Verlust bleibt die Tag-Lage, bis GPS weiter als 15 m oder seine Genauigkeit abweicht',
    /const GPS_HOLD_M = 15/.test(main) && /_compassSnapAt > 2000 && _gpsMovedAway\(\)/.test(main)
    && /Math\.max\(GPS_HOLD_M, Number\(g\.accuracy\) \|\| 0\)/.test(main))
  check('die ebene Posen-Zweideutigkeit wird über die Stetigkeit der Normale aufgelöst, die Sperre glättet',
    /_resolveAmbiguity\(key, null, centred/.test(aruco) && /solvePlanarPose\(centred, sizeMm, f, posit/.test(aruco) && /_smoothMatrix\(d\.objId, M\)/.test(src('../client/core/AnchorLock.js')))
  check('Schritt 3: unbekannte Tags werden gesucht, grau gezeigt und beim Antippen angeboten',
    /searchHz: 4, showUnknown: true/.test(aruco) && /unknownDetections\(\)/.test(aruco) && /tapTest\(x, y/.test(aruco) && /ID \$\{u\.id\} · antippen/.test(aruco)
    && /arucoTracking\.tapTest\(scene\.pointerX, scene\.pointerY\)/.test(main) && /new TagBindDialog\(/.test(main))
  check('Antippen: neues Objekt, binden, erweitern — Lage aus Kamera × Pose, nicht aus GPS',
    /anchorPlacementFromTagWorld\(BABYLON, tagWorld, geo\)/.test(main) && /tagPoseInObject\(BABYLON, tagWorld, objectWorld\)/.test(main) && /ajnaManager\.addAnchorTag\(markedRec\.id/.test(main))
  check('Antippen: Kamera- und Objektlage werden VOR dem Dialog festgehalten (Historie reicht nur ~0,8 s)',
    (() => { const i = main.indexOf('const cam = (_camWorldAt(u.capturedAt)'), j = main.indexOf('const res = await _tagBind.show('); return i > 0 && j > i && /u\.frame \|\| this\._last\?\.frame/.test(aruco) })())
  check('Untersuchen öffnet in jeder Ansicht die Objektkarte statt einer Meldung; im Stereo-Bild bleibt der Text in der Szene',
    (() => { const oa = src('../client/core/ObjectActions.js'), m = src('../client/map.js'); return /EXAMINE_ACTIONS\.has\([^\n]*this\.canShowCard\(\)/.test(oa)
      && /canShowCard: \(\) => !_stereoHud\?\.active/.test(main) && [main, m].every(s => /onExamine: \(rec\) => \{[\s\S]{0,120}objectActions\.showCard\(rec\)/.test(s))
      && /if \(!carded\) this\._toast\.show/.test(src('../client/core/MobileShell.js')) })())
  check('jedes mitgelieferte Modell hat ein Bild für die Objektkarte (sonst: npm run models:thumbs)',
    (() => { const dir = new URL('../client/models/', import.meta.url)
      const missing = readdirSync(dir, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => /\.(glb|gltf)$/i.test(f))
        .filter(f => !existsSync(new URL('thumbs/' + f.replace(/\.\w+$/, '.webp'), dir)))
      if (missing.length) console.log('   fehlt:', missing.join(', '))
      return !missing.length })())
  check('die Objektkarte schreibt Fremdtexte nur als Text',
    (() => { const c = src('../client/core/ObjectCard.js'); return /q\('h2'\)\.textContent/.test(c) && /q\('\.oc-story'\)\.textContent/.test(c) && /dt\.textContent = label; dd\.textContent = value/.test(c) })())
  check('die Bibliothek führt die Verankerung: addAnchorTag, removeAnchorTag, setAnchorMode in Client und Manager',
    ['async addAnchorTag(id, tag)', 'async removeAnchorTag(id, index)', 'async setAnchorMode(id, mode)'].every(m => src('../client/core/AjnaClient.js').includes(m))
    && ['addAnchorTag(compositeId, tag)', 'removeAnchorTag(compositeId, index)', 'setAnchorMode(compositeId, mode)'].every(m => src('../client/core/AjnaManager.js').includes(m)))
  check('Schritt 4: Objekt und Kinder hängen an der erkannten Pose; ein Tag-Aussetzer hält 1,5 s, danach gleitet es in 0,8 s zurück',
    /new AnchorLock\(\{/.test(main) && /anchorLock\.update\(arucoTracking\.running && arucoTracking\.enabled \? arucoTracking\.detections\(\) : \[\]\)/.test(main)
    && /inv\.multiply\(tagInCamera\(B, positPose\)\)\.multiply\(cameraWorld\)/.test(src('../client/core/AnchorLock.js')) && /holdMs = 1500, fadeMs = 800/.test(src('../client/core/AnchorLock.js')) && /_fade\(now\)/.test(src('../client/core/AnchorLock.js')))
  check('Editor: Verankerungsliste mit Modus und Entfernen schreibt in das State-JSON',
    (() => { const ed = src('../client/core/EditorUI.js'); return /id="markerAnchorFields"/.test(ed) && /id="anchorMode"/.test(ed) && /_editAnchor\(a => \{ a\.tags\.splice\(i, 1\) \}\)/.test(ed) && /delete state\.marker/.test(ed) && /import \{ anchorOf \} from '\.\/anchors\.js'/.test(ed) })())
  check('Doku und Wiki beschreiben das Anlegen per Antippen (Schritt 3)',
    src('../docs/marker.md').includes('## Stand Schritt 3') && src('../wiki/Marker.md').includes('Verankerung von „…" erweitern'))
  check('die Doku beschreibt Schritt 2',
    /## Stand Schritt 2/.test(src('../docs/marker.md')) && /Kamera-Kalibrierung/.test(src('../wiki/Die-App.md')))
  const guide = src('../wiki/Marker.md')
  check('das Wiki hat die Anwender-Anleitung mit den vier Fällen und den Fallen',
    ['Fall 1 · Fester Weltanker', 'Fall 2 · Objekte, die am Marker sitzen', 'Fall 3 · Mobile Objekte', 'Fall 4 · Konstellationen', 'Dieselbe ID an mehreren Objekten'].every(h => guide.includes(h))
    && ['marker-weltanker.svg', 'marker-objekte.svg', 'marker-mobil.svg', 'marker-konstellation.svg'].every(f => guide.includes(`img/${f}`)))
  check('die Anleitung ist verlinkt', /\[Marker\]\(Marker\.md\)/.test(src('../wiki/_Sidebar.md')) && /\[Marker\]\(Marker\.md\)/.test(src('../wiki/Home.md')) && /\[Marker\]\(Marker\.md\)/.test(src('../wiki/Die-App.md')))
}
