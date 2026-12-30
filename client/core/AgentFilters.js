// AgentFilters — verwaltet die per-User-Filter-Einstellungen "welche Layer
// will ich von welchem Agent sehen", lädt die Manifests vom Server, und
// stellt die Match-Funktion bereit, die mapUpdateMarkers + syncSceneObjects
// vor dem Rendern aufrufen.
//
// Speicher: localStorage, Key `ajna.layer_filters`.
//   Format: { [source]: [layerKey1, layerKey2, ...] }
//
// Semantik:
//   • Quelle nicht in localStorage → Default = alles anzeigen
//   • Liste enthält "all" → alles anzeigen (egal welche anderen Layer)
//   • Liste leer ([]) → nichts aus dieser Quelle anzeigen
//   • Sonst: matched, wenn IRGENDEIN gewählter Layer auf das Objekt passt
//
// Layer-Predicate (V1, einfach):
//   null              → matcht alles ("all"-Layer)
//   { field: "...",   → matcht record.<dot.path> === value
//     equals: "..." }

import { ALL, isScanMode, modeOf, modeOfLayer } from './scanModes.js'

const STORAGE_KEY = 'ajna.layer_filters'

// Layer-Schlüssel wurden am 23.09.2026 auf Englisch umgestellt
// (docs/key-rename.md). Was ein Spieler vorher gewählt hat, steht in SEINEM
// Browser — ohne diese Umschlüsselung stünden nach dem Update alle
// Inhaltsfilter wieder auf Anfang, und zwar unbemerkt: Eine unbekannte
// Auswahl ist kein Fehler, sie zeigt nur nichts mehr an.
//
// Darf stehen bleiben, bis niemand mehr eine alte Auswahl mit sich herumträgt.
const LAYER_ALT_NEU = {
  gastro: 'food', rast: 'rest', historisch: 'historic', natur: 'nature',
  kultur: 'cultural', geschuetzt: 'protected', erloschen: 'revoked',
}

function umschluesseln(auswahl) {
  const raus = {}
  for (const [quelle, liste] of Object.entries(auswahl)) {
    raus[quelle] = Array.isArray(liste)
      ? [...new Set(liste.map(k => LAYER_ALT_NEU[k] || k))]
      : liste
  }
  return raus
}

// AR-Render-Budget: maximale Anzahl gleichzeitig gerenderter Objekte JE AGENT
// (Source). Begrenzt die Sichtweite indirekt — gerendert werden nur die X
// kamera-nächsten Objekte einer Source. Dichte Agents (WiGLE) werden so stark
// vereinfacht, dünne (AIS) bleiben komplett sichtbar (Liste < Budget = alle).
// Pro Agent überschreibbar via Manifest-Feld `render_budget` (NEGATIV =
// unbegrenzt, z. B. ein Flugzeug-Tracker mit großer Reichweite; 0 heisst
// „nicht gesetzt" — siehe `zahlOderNull`).
const DEFAULT_RENDER_BUDGET = 50

// Sichtweite JE QUELLE, in Metern. Der Regler „Objekte" in den Einstellungen
// gilt fuer alles — und genau darin liegt ein Zielkonflikt: Ein Flugzeug in
// 11 km Entfernung ist erwuenscht, ein Wegekreuz in 11 km ist Rauschen. Wer den
// Regler so weit zudreht, dass die Denkmaeler ausduennen, verliert die
// Flugzeuge mit.
//
// Deshalb darf eine Quelle ihre eigene, ENGERE Grenze nennen
// (`render_range_m` im Manifest). Der Regler bleibt der Herr im Haus: Es gilt
// immer der kleinere der beiden Werte, nie der groessere.
const DEFAULT_RENDER_RANGE_M = Infinity

/**
 * Zahl aus einem Manifest-Feld — oder null, wenn nichts drinsteht.
 *
 * NULL UND 0 SIND BEIDE „NICHT GESETZT". Das ist keine Willkür: PocketBase legt
 * eine neu hinzugefügte Zahlenspalte bei BESTEHENDEN Zeilen mit 0 an. Hätte 0
 * weiterhin „unbegrenzt" bedeutet — so stand es ursprünglich in der Doku —,
 * dann hätte allein das Hinzufügen der Spalte jedem Agenten sein Render-Budget
 * aufgehoben, und WiGLE hätte statt 50 seine fuenfhundert Netze gezeichnet.
 *
 * „Unbegrenzt" sagt man deshalb mit einer NEGATIVEN Zahl.
 */
const zahlOderNull = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Zeitpunkt, zu dem ein Manifest seinen Namen beansprucht hat.
 *
 * WARUM NICHT EINFACH `created`: Das Feld kam erst per Migration in die
 * Collection, und PocketBase füllt Autodate-Felder für BESTEHENDE Zeilen nicht
 * nach. Alle Manifeste, die älter sind als diese Migration, haben dort einen
 * leeren String — auf einer gewachsenen Instanz sind das fast alle.
 *
 * Genau daran ist die Namensfrage einmal still gescheitert: Waren beide Daten
 * leer, entschied die Notfallregel nach DATENSATZ-ID, also nach einem
 * Zufallsstring. Auf einer Instanz hielt ein drei Wochen totes Konto dadurch
 * fünf von acht Agentennamen, der Filterdialog bot dessen veraltete Schichten
 * an, und die Objekte der laufenden Agenten passten auf keine davon — sie
 * blieben sichtbar, was immer der Spieler anklickte.
 *
 * `updated` ist die beste verbleibende Schranke: Für eine alte Zeile ist sie
 * alt, für eine neue neu. Die Reihenfolge stimmt damit wieder, auch ohne
 * `created`.
 *
 * @returns {string} sortierbarer Zeitstempel, '' wenn nichts bekannt ist
 */
export const anspruchsZeit = (m) => String(m?.created || m?.updated || '')

/**
 * Hat `a` den Namen früher beansprucht als `b`?
 *
 * Der ÄLTERE gewinnt — das ist der Schutz gegen Übernahme: Wer einen Namen
 * zuerst führt, behält ihn, und ein neues Konto kann ihn nicht an sich ziehen.
 * Wer beide Konten besitzt, trägt das zweite bei `delegates` des älteren ein.
 *
 * Die ID entscheidet nur noch bei exakt gleichem Zeitstempel — dann ist sie
 * kein Zufall, sondern schlicht ein stabiles Losverfahren.
 */
export function beanspruchtFrueher(a, b) {
  const za = anspruchsZeit(a), zb = anspruchsZeit(b)
  if (za !== zb) return za < zb
  return String(a?.id) < String(b?.id)
}

export class AgentFilters {
  constructor(ajna) {
    this.ajna = ajna
    /** @type {Record<string, any[]>}  source → manifest.layers (gemerged) */
    this._layersBySource = {}
    /** @type {Record<string, Record<string, object>>}  source → { origin: Inhaber-Manifest } */
    this._ownerBySource = {}
    /** @type {Record<string, string[]>}  source → ausgewählte Layer-Keys */
    this._selection = this._loadSelection()
    /** Scanner preset on top of the selection (scanModes.js); not stored. */
    this._mode = ALL
    /** @type {Record<string, string[]>}  layers switched on beside the preset; gone with the next one */
    this._extra = {}
    this._listeners = new Set()
    /** Schon gemeldete Namens-Kollisionen — die Meldung wiederholt sich sonst
     *  bei jedem Abgleich (alle drei Minuten), obwohl sich nichts geändert hat. */
    this._gemeldet = new Set()
  }

  // ───────────────────────────────────────────────────────────────────
  //  Manifest-Loading
  // ───────────────────────────────────────────────────────────────────

  /**
   * Lädt die Manifests und ordnet sie den Sources zu.
   *
   * NAMENSINHABER: Auf EINEM Server gehört ein Source-Name genau EINEM Konto —
   * dem, das ihn zuerst registriert hat (frühestes `created`). Manifeste
   * desselben Servers mit gleicher Source, aber anderem Owner, sind
   * Namensanmaßungen und werden verworfen. Vorher wurden sie verschmolzen
   * („der letzte Owner gewinnt"), womit ein beliebiges Konto Anzeigename,
   * Beschreibung, Ebenen und Render-Budget einer fremden Quelle überschreiben
   * konnte. Der Unique-Index der Collection ist `(source, owner)` und
   * verhindert das nicht — die Regel lebt hier.
   *
   * ÜBER SERVER HINWEG wird weiter verschmolzen: dass „poi-bridge" auf zwei
   * Servern läuft, ist der Normalfall, und der Filterdialog soll dafür EINEN
   * Eintrag zeigen. Der Namensinhaber wird deshalb JE SERVER geführt — genau
   * so prüft `provenanceOf()` später die Herkunft eines Objekts.
   */
  async refreshManifests() {
    const manifests = await this.ajna.listAgentManifests().catch(err => {
      console.warn('[filters] manifest fetch failed:', err?.message || err)
      return []
    })

    // 1) Je (Server, Source) den frühesten Eintrag bestimmen.
    const inhaber = new Map()          // JSON.stringify([origin, source]) → Manifest
    const verworfen = []
    for (const m of manifests) {
      if (!m?.source) continue
      const schluessel = JSON.stringify([m._origin || '', m.source])
      const bisher = inhaber.get(schluessel)
      if (!bisher) { inhaber.set(schluessel, m); continue }
      if (beanspruchtFrueher(m, bisher)) { verworfen.push(bisher); inhaber.set(schluessel, m) }
      else verworfen.push(m)
    }
    // Einmal je Kollision melden, nicht bei jedem Abgleich. Und den SERVER
    // benennen: „auf diesem Server" ist nichtssagend, sobald mehrere verbunden
    // sind — und dann ist es meist ein anderer als der, an den man denkt.
    for (const m of verworfen) {
      const marke = `${m._origin || ''}|${m.source}|${m.id}`
      if (this._gemeldet.has(marke)) continue
      this._gemeldet.add(marke)
      const inhaberVon = inhaber.get(JSON.stringify([m._origin || '', m.source]))

      // Hat der Inhaber dieses Konto DELEGIERT, ist die Frage beantwortet und
      // die Meldung nur noch Lärm. Zwei Manifest-Zeilen bleiben zwar bestehen
      // — Delegation räumt nichts weg, sie ändert nur die Beurteilung der
      // OBJEKTE —, aber wer sie ausgesprochen hat, will darüber nicht bei
      // jedem Start informiert werden.
      const erlaubt = Array.isArray(inhaberVon?.delegates) ? inhaberVon.delegates : []
      if (erlaubt.includes(m.owner)) continue

      // Die FOLGE mitsagen: Ohne sie wirkt das wie eine Randnotiz, dabei
      // erklärt sie die roten „angeblich"-Marken an den Objekten des
      // verworfenen Kontos (siehe Provenance.js). Wer beides nicht in
      // Verbindung bringt, sucht den Fehler an der falschen Stelle.
      // DIE ENTSCHEIDUNG NACHPRÜFBAR MACHEN. Sie hing schon einmal an einem
      // leeren `created` und fiel dadurch nach Datensatz-ID — unsichtbar. Wer
      // die Zeitpunkte sieht, erkennt sofort, wenn sie fehlen.
      const woher = (x) => x?.created ? 'created' : (x?.updated ? 'updated (created fehlt)' : 'unbekannt')
      console.warn(`[filters] Zwei Konten beanspruchen den Namen "${m.source}" auf `
        + `${this._serverName(m._origin)}. Anspruch: ${inhaberVon?.owner} seit `
        + `${anspruchsZeit(inhaberVon) || '?'} (${woher(inhaberVon)}), ${m.owner} seit `
        + `${anspruchsZeit(m) || '?'} (${woher(m)}). `
        + `Es gilt der ältere Eintrag (${inhaberVon?.owner}); `
        + `verworfen wurde der von ${m.owner}. Objekte des verworfenen Kontos `
        + `erscheinen dadurch als „angeblich ${m.agent_name || m.source}". `
        + `Gehören beide Konten dir, trage ${m.owner} bei „delegates" des älteren Manifests ein.`)
    }

    // 2) Nur die Namensinhaber zu Sources verschmelzen (über Server hinweg).
    const bySource = {}
    const ownerBySource = {}           // source → { [origin]: ownerId }
    const sortiert = [...inhaber.values()].sort((a, b) => (a.created || '').localeCompare(b.created || ''))
    for (const m of sortiert) {
      const src = m.source
      if (!bySource[src]) {
        bySource[src] = {
          source: src,
          agent_name: m.agent_name || src,
          description: m.description || '',
          // Optional, abwärtskompatibel: erst gesetzt, wenn ein Agent das Feld
          // publisht. undefined → Client-Default (DEFAULT_RENDER_BUDGET).
          render_budget: zahlOderNull(m.render_budget),
          render_range_m: zahlOderNull(m.render_range_m),
          layers: []
        }
        ownerBySource[src] = {}
      }
      // Ganzes Inhaber-Manifest merken: Herkunft braucht Owner, Handle und Siegel.
      ownerBySource[src][m._origin || ''] = m
      // Layer dedup nach key — hier nur noch über SERVER hinweg, nicht über Owner.
      const existingKeys = new Set(bySource[src].layers.map(l => l.key))
      for (const layer of (m.layers || [])) {
        if (!layer?.key) continue
        if (existingKeys.has(layer.key)) continue
        bySource[src].layers.push(layer)
        existingKeys.add(layer.key)
      }
    }

    this._layersBySource = bySource
    this._ownerBySource = ownerBySource
    this._emit()
  }

  /**
   * Inhaber-Manifest eines Source-Namens auf einem bestimmten Server.
   * @returns {object|null} Manifest oder null, wenn dort niemand registriert ist
   */
  _inhaberFor(source, origin = '') {
    return this._ownerBySource?.[source]?.[origin] ?? null
  }

  /**
   * Konto, dem ein Source-Name auf einem Server gehört.
   * @returns {string|null} Owner-ID oder null
   */
  ownerFor(source, origin = '') {
    return this._inhaberFor(source, origin)?.owner ?? null
  }

  /**
   * Herkunft eines Objekts — beantwortet „stammt das wirklich von dem Agenten,
   * als der es sich ausgibt?".
   *
   * `state.source` ist eine ungeprüfte Selbstauskunft: der Server schreibt sie
   * nicht, jedes Konto kann sie setzen. Belastbar ist ausschließlich `owner`
   * (serverseitig in `onRecordCreateRequest` gesetzt). Verglichen wird deshalb
   * der Owner des Objekts mit dem Owner des Manifests — und zwar auf DEMSELBEN
   * Server, weil Konto-IDs nur dort etwas bedeuten.
   *
   * @returns {{status:'user'|'agent'|'unregistered'|'mismatch',
   *            source:string|null, agentName:string|null}}
   */
  provenanceOf(record) {
    const source = record?.state?.source
    if (!source) return { status: 'user', source: null, agentName: null, handle: null, sealed: false }

    const origin = record?._origin || ''
    const inhaber = this._inhaberFor(source, origin)
    if (!inhaber) {
      return { status: 'unregistered', source, agentName: null, handle: null, sealed: false }
    }

    // Objekt-Owner ist roh (Fremdschlüssel werden nicht umgeschrieben),
    // Manifest-Owner ebenso — direkter Vergleich ist also korrekt.
    //
    // Dazu die vom INHABER benannten Konten: Ein Betreiber, der seine Agents
    // unter einem zweiten Konto ausrollt, soll dafür keine Fälschungs-Marke
    // bekommen. Sicher ist das, weil nur der Inhaber seine eigene Liste
    // schreiben kann (updateRule) und nur SEINE Liste gelesen wird — wer sich
    // im eigenen, ohnehin verworfenen Manifest selbst delegiert, gewinnt nichts.
    const vertraut = Array.isArray(inhaber.delegates) ? inhaber.delegates : []
    const passt = record.owner === inhaber.owner || vertraut.includes(record.owner)
    const handle = inhaber.owner_handle || null
    const agentName = inhaber.agent_name || source
    if (!passt) return { status: 'mismatch', source, agentName, handle, sealed: !!inhaber.owner_sealed }

    // Der Handle stimmt — aber erst das Betreiber-Siegel macht daraus eine
    // Bestätigung. Ohne Siegel ist es nur ein Konto, das diesen Namen führt.
    return inhaber.owner_sealed
      ? { status: 'agent', source, agentName, handle, sealed: true }
      : { status: 'unsealed', source, agentName, handle, sealed: false }
  }

  /**
   * Manifeste selbst aktuell halten: sofort (falls eingeloggt), bei jedem
   * Auth-Wechsel UND periodisch. Nötig, weil onAuthChanged bei BESTEHENDER
   * Session (Reload) NICHT feuert (PB authStore.onChange ohne fireImmediately) —
   * sonst bliebe die (in-memory) Manifest-Liste leer und getSources() gäbe [],
   * womit z. B. die Interest-Area OHNE Quellen publiziert würde (Agents wie der
   * World-Director sehen sie dann nicht). Periodisch, damit neu gestartete Agents
   * ohne Reload sichtbar werden. Idempotent.
   */
  startAutoRefresh(intervalMs = 180000) {
    if (this._autoStarted) return this
    this._autoStarted = true
    const tryRefresh = () => { if (this.ajna.isLoggedIn?.()) this.refreshManifests().catch(() => {}) }
    tryRefresh()
    this.ajna.onAuthChanged?.(u => { if (u) this.refreshManifests().catch(() => {}) })
    this._autoTimer = setInterval(tryRefresh, intervalMs)
    return this
  }

  /** Lesbarer Name eines Servers; ohne Registrierung bleibt die Kennung. */
  _serverName(origin) {
    try {
      const s = (this.ajna.getServers?.() || []).find(x => x.id === origin)
      if (s) return `"${s.label || s.url || s.id}"`
    } catch { /* Registry nicht da → Kennung */ }
    return origin ? `Server ${origin}` : 'dem Standard-Server'
  }

  /** Alle bekannten Sources (typisch: 1–N pro registriertem Agent). */
  getSources() {
    return Object.values(this._layersBySource).sort((a, b) =>
      (a.agent_name || '').localeCompare(b.agent_name || ''))
  }

  /**
   * Render-Budget einer Source (max. gleichzeitig gerenderte Objekte in der
   * AR-Szene). Manifest-`render_budget` überschreibt den Default; 0/negativ
   * bedeutet unbegrenzt (→ Infinity). syncSceneObjects rendert daraufhin nur
   * die kamera-nächsten N Objekte dieser Source.
   * @param {string} source
   * @returns {number}  positive Zahl oder Infinity
   */
  getRenderBudget(source) {
    const o = this._layersBySource[source]?.render_budget
    if (o == null || o === 0) return DEFAULT_RENDER_BUDGET   // nicht gesetzt
    return o < 0 ? Infinity : o                              // negativ = unbegrenzt
  }

  /**
   * Sichtweite einer Source in Metern — `render_range_m` aus dem Manifest.
   *
   * Ohne Angabe: unbegrenzt, also gilt allein der Regler. Mit Angabe gilt der
   * KLEINERE von beiden; eine Quelle kann sich damit selbst zügeln, aber
   * niemals weiter reichen, als der Spieler erlaubt hat.
   * @param {string} source
   * @returns {number}  Meter oder Infinity
   */
  getRenderRange(source) {
    const o = this._layersBySource[source]?.render_range_m
    if (o == null || o === 0) return DEFAULT_RENDER_RANGE_M  // nicht gesetzt
    return o < 0 ? Infinity : o                              // negativ = unbegrenzt
  }


  // ───────────────────────────────────────────────────────────────────
  //  Selektion (User-Setting)
  // ───────────────────────────────────────────────────────────────────

  /** Aktuelle Auswahl für eine Source, oder `undefined` wenn nicht gesetzt. */
  getSelection(source) {
    return this._selection[source]
  }

  /** Setzt die ausgewählten Layer-Keys für eine Source und persistiert. */
  setSelection(source, layerKeys) {
    if (Array.isArray(layerKeys) && layerKeys.length === 0) {
      this._selection[source] = []   // explizit "nichts anzeigen"
    } else if (Array.isArray(layerKeys)) {
      this._selection[source] = [...layerKeys]
    } else {
      delete this._selection[source] // null/undefined → default (alles)
    }
    this._saveSelection()
    this._emit()
  }

  /** Alles für eine Source zurücksetzen (Default = alles anzeigen). */
  clearSelection(source) {
    delete this._selection[source]
    this._saveSelection()
    this._emit()
  }

  /** Active scanner preset ('all' = none). */
  getMode() { return this._mode }

  setMode(key) {
    const next = isScanMode(key) ? key : ALL
    if (next === this._mode) return
    this._mode = next
    this._extra = {}
    this._emit()
  }

  _layers(source) { return this._layersBySource[source]?.layers || [] }

  /** Does the active preset cover this layer? */
  inMode(source, layer) {
    return this._mode === ALL || modeOfLayer(source, this._layers(source), layer) === this._mode
  }

  /** Layers of a source that are really on screen: own selection and preset together. */
  shownLayers(source) {
    const selected = this._selection[source], extra = this._extra[source] || []
    return this._layers(source)
      .filter(l => (selected === undefined || selected.includes(l.key)) && (this.inMode(source, l) || extra.includes(l.key)))
      .map(l => l.key)
  }

  /**
   * Take over what the switches of a source show after a tap. A layer outside
   * the preset is added to it for now; the stored selection only changes where
   * the player really chose something else.
   */
  setShownLayers(source, keys) {
    if (this._mode === ALL) { this.setSelection(source, keys); return }
    const layers = this._layers(source), all = layers.map(l => l.key)
    const outside = layers.filter(l => !this.inMode(source, l)).map(l => l.key)
    this._extra[source] = outside.filter(k => keys.includes(k))
    const before = this._selection[source] ?? all
    let next = all.filter(k => keys.includes(k) || (outside.includes(k) && before.includes(k)))
    // The "everything" layer stands for all of them, see nextSelection.
    if (next.length < all.length) next = next.filter(k => layers.find(l => l.key === k).predicate)
    if (next.length !== before.length || next.some(k => !before.includes(k))) this.setSelection(source, next)
    else this._emit()
  }

  /** Theme of an object (scanModes.js) or null. */
  modeOf(record) {
    return modeOf(record, this._layersBySource[record?.state?.source]?.layers, matchesPredicate)
  }

  /**
   * Match-Funktion für mapUpdateMarkers / syncSceneObjects.
   * Returns true → Objekt rendern, false → ausblenden.
   */
  matches(record) {
    if (this._mode !== ALL && this.modeOf(record) !== this._mode && !this._isExtra(record)) return false
    return this._matchesSelection(record)
  }

  _isExtra(record) {
    const source = record?.state?.source, extra = source && this._extra[source]
    return !!extra?.length && this._layers(source).some(l => extra.includes(l.key) && matchesPredicate(record, l.predicate))
  }

  _matchesSelection(record) {
    const source = record?.state?.source
    if (!source) return true                // user-created / nicht-Agent-Objekte immer sichtbar
    const selected = this._selection[source]
    if (selected === undefined) return true // noch nie konfiguriert → default = alles
    if (selected.length === 0) return false // explizit deaktiviert
    if (selected.includes('all')) return true

    const manifest = this._layersBySource[source]
    if (!manifest) return true              // ohne Manifest können wir nicht filtern

    for (const key of selected) {
      const layer = manifest.layers.find(l => l.key === key)
      if (!layer) continue
      if (!layer.predicate) return true     // null-predicate-Layer → "all"-artig
      if (matchesPredicate(record, layer.predicate)) return true
    }

    // Passt das Objekt zu KEINER Schicht des Manifests, konnte der Spieler es
    // nie abwählen — dann ist Ausblenden kein Filtern, sondern stilles
    // Verschwinden. Solche Nachzügler zeigen wir. (Wer wirklich nichts von
    // dieser Quelle sehen will, wählt alles ab: das greift weiter oben.)
    return !manifest.layers.some(l => l.predicate && matchesPredicate(record, l.predicate))
  }

  /**
   * Event-Subscribe: Listener wird gerufen bei Manifest- oder Selektions-
   * Änderungen. Konsumenten triggern damit ein Re-Render.
   * @returns {() => void} unsubscribe
   */
  onChange(listener) {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  // ───────────────────────────────────────────────────────────────────
  //  Internals
  // ───────────────────────────────────────────────────────────────────

  _emit() {
    for (const l of this._listeners) {
      try { l() } catch (e) { console.warn('[filters] listener error', e) }
    }
  }

  _loadSelection() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return {}
      return umschluesseln(parsed)
    } catch {
      return {}
    }
  }

  _saveSelection() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this._selection))
    } catch (err) {
      console.warn('[filters] localStorage write failed:', err?.message || err)
    }
  }
}

function matchesPredicate(record, predicate) {
  if (!predicate || typeof predicate !== 'object') return true
  if (typeof predicate.field === 'string' && 'equals' in predicate) {
    return _getField(record, predicate.field) === predicate.equals
  }
  // `oneOf`: mehrere Werte auf EINE Schicht. Ohne das bräuchte „Gastronomie"
  // fünf Schalter (Café, Restaurant, Bar, Pub, Imbiss) — und der Filterdialog
  // würde vor lauter Einzelposten unbenutzbar.
  if (typeof predicate.field === 'string' && Array.isArray(predicate.oneOf)) {
    return predicate.oneOf.includes(_getField(record, predicate.field))
  }
  // `exists`: „irgendein Wert steht in diesem Feld". Nötig für Schichten, die
  // sich über die ANWESENHEIT eines Merkmals definieren — alles Historische
  // trägt ein `historic`-Etikett, aber mit zwei Dutzend verschiedenen Werten.
  if (typeof predicate.field === 'string' && 'exists' in predicate) {
    const v = _getField(record, predicate.field)
    const da = v !== undefined && v !== null && v !== ''
    return predicate.exists ? da : !da
  }
  // Platz für AND/OR/regex etc.
  return false
}

function _getField(obj, dotPath) {
  let cur = obj
  for (const part of dotPath.split('.')) {
    if (cur == null) return undefined
    cur = cur[part]
  }
  return cur
}
