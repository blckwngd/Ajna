// NearbyList — die Liste unter dem Scanner (ScannerView.js): die nächsten
// Objekte, je Zeile Richtungspfeil, Name, Art und Entfernung. Antippen wählt
// aus; was man mit dem Objekt tun kann, steht in der Auswertung
// (TargetPanel.js), nicht in jeder Zeile.
//
// Update-Strategie (bewusst zweigeteilt, Bedienbarkeit vor Aktualität):
//   • DATEN live: onObjectsChanged aktualisiert Texte/Distanzen IN PLACE
//     (gedrosselt) — nichts springt unterm Finger weg.
//   • SORTIERUNG nur bei größeren Änderungen (das Set der Top-N ändert sich,
//     oder der Spieler hat sich > RESORT_MOVE_M bewegt) und spätestens 1×/Minute.
//
// Die Liste ist zugleich die EINE Datenquelle des Scanners: `onData` gibt
// alle Kandidaten mit Entfernung heraus, damit Sichtscheibe und Liste nie
// Verschiedenes zeigen.

import { renderServerBadge, injectServerBadgeStyles, escapeHtml } from './ServerBadge.js'
import { renderProvenanceBadge, injectProvenanceStyles } from './Provenance.js'
import { rangiereNachPeilung } from './PointingResolver.js'
import { PRESENCE_TYPE, zeigeAnwesenheit, anwesenheitsText } from './PresenceService.js'
import { t } from './i18n.js'
import { worldObjects } from './containers.js'
import { bearingDeg, distanceText } from './scanReadings.js'

const MAX_ROWS = 20
const DATA_THROTTLE_MS = 500     // In-Place-Updates bündeln
const RESORT_INTERVAL_MS = 60000 // Sortierung spätestens 1×/Minute
const RESORT_MOVE_M = 25         // …oder wenn der Spieler sich so weit bewegt hat
const R_EARTH = 6378137

const distM = (aLat, aLon, bLat, bLon) => {
  const dLat = (bLat - aLat) * Math.PI / 180
  const dLon = (bLon - aLon) * Math.PI / 180
  const mLat = (aLat + bLat) / 2 * Math.PI / 180
  return Math.hypot(dLon * R_EARTH * Math.cos(mLat), dLat * R_EARTH)
}

// Objekt-Typ → Anzeige-Label (Fallback: Roh-Typ). Leerer Typ = kein Badge.
const TYPE_LABELS = {
  npc: 'NPC', enemy: 'Gegner', poi: 'POI', item: 'Item', hint: 'Hinweis',
  dragon: 'Drache', animal: 'Tier', wifi: 'WLAN', ship: 'Schiff',
  aircraft: 'Flugzeug', call: 'Auftrag', uwb_anchor: 'UWB-Anker',
  chest: 'Truhe', diamond: 'Diamant', robot: 'Roboter', default: 'Objekt', mast: 'Mast',
}
/** Was es ist: der Agent darf es genauer sagen (`state.label`, z. B. „Straßenbahn"). */
export function kindLabel(o) {
  const eigen = o?.state?.label
  if (typeof eigen === 'string' && eigen.trim()) return eigen.trim()
  const k = String(o?.type || '').toLowerCase()
  return k ? t(TYPE_LABELS[k] || k) : ''
}

export class NearbyList {
  /**
   * @param {{ajna:object, container:HTMLElement, getPosition:()=>({lat:number,lon:number}|null),
   *          onPick:(record)=>void, onData:(data:{pos:object|null, all:Array<{o:object,d:number}>})=>void}} opts
   */
  constructor({ ajna, container, getPosition, onPick = null, onData = null, filters = null,
                onOben = null, onAuswahl = null }) {
    // Zwei verschiedene Ereignisse, absichtlich getrennt:
    //   onOben    — was gerade oben steht, WÄHREND gepeilt wird. Fließend,
    //               darf sich im Sekundentakt ändern.
    //   onAuswahl — was festgehalten (oder gelöst) wurde. Eine Entscheidung.
    // Der Aufrufer spricht das eine unterbrechend, das andere als Ansage.
    this.onOben = onOben
    this.onAuswahl = onAuswahl
    /** Blickrichtung in Grad, solange gepeilt wird — sonst null. */
    this._peilung = null
    /** Entfernungsband beim Peilen ({minM, maxM}) — sonst null. */
    this._band = null
    /** Festgehaltenes Objekt (bleibt oben, bis es aufgehoben wird). */
    this._gesperrt = null
    // `filters` (AgentFilters) nur für die Herkunftsprüfung — ohne sie bleibt
    // die Liste unverändert, das Badge entfällt schlicht.
    this.filters = filters
    this.ajna = ajna
    this.container = container
    this.getPosition = getPosition
    this.onPick = onPick
    this.onData = onData
    /** Kurs, gegen den die Pfeile zeigen (0 = Norden oben). */
    this._heading = 0
    injectServerBadgeStyles()
    injectProvenanceStyles()
    this._rows = new Map()        // id → {el, arrowEl, nameEl, subEl, distEl, subSig, bearing}
    this._order = []              // aktuell dargestellte Reihenfolge (ids)
    this._active = false
    this._unsub = null
    this._dataTimer = null
    this._resortTimer = null
    this._lastSortPos = null
    this._selectedId = null
    this._injectStyles()
    this._buildSkeleton()
  }

  /** Tab sichtbar? Startet/stoppt Subscription + Timer (Akku). */
  setActive(on) {
    if (on === this._active) return
    this._active = on
    if (on) {
      this._unsub = this.ajna.onObjectsChanged(() => this._scheduleData())
      // Filter-Auswahl ändert die Liste, ohne dass sich Objekte ändern — ohne
      // dieses Abo bliebe die alte Auswahl stehen, bis zufällig etwas anderes
      // die Liste anfasst.
      this._unsubFilters = this.filters?.onChange?.(() => this._resort()) || null
      this._resortTimer = setInterval(() => this._resort(), RESORT_INTERVAL_MS)
      this._resort()   // sofort frisch aufbauen
    } else {
      try { this._unsub?.() } catch {}
      try { this._unsubFilters?.() } catch {}
      this._unsub = null
      this._unsubFilters = null
      clearInterval(this._resortTimer); this._resortTimer = null
      clearTimeout(this._dataTimer); this._dataTimer = null
    }
  }

  /**
   * Blickrichtung setzen — solange eine anliegt, sortiert die Liste nach
   * PEILUNG statt nach reiner Entfernung: Was man ansieht, steht oben.
   *
   * `null` schaltet zurück auf Entfernung. Der Aufrufer ruft das im Takt,
   * solange der Knopf gehalten wird.
   */
  setPeilung(kursGrad, band = null) {
    const k = Number.isFinite(kursGrad) ? kursGrad : null
    const b = band || null
    if (this._peilung === k && this._band === b) return
    this._peilung = k
    this._band = b
    this._resort()
  }

  /**
   * Oberstes Objekt festhalten und zurückgeben.
   *
   * Nach dem Loslassen soll die Auswahl STEHEN bleiben — sonst wandert sie
   * beim nächsten Schritt weg, und man greift ins Leere. Das gesperrte Objekt
   * bleibt deshalb auch dann oben, wenn wieder nach Entfernung sortiert wird.
   */
  sperreOben() {
    const id = this._order[0] || null
    this._gesperrt = id
    this._peilung = null
    this._band = null
    this.select(id)
    this._resort()
    return id ? (this.ajna.getObjectById?.(id) || null) : null
  }

  /** Ein bestimmtes Objekt festhalten (angetippt statt angepeilt). */
  lock(id) {
    this._gesperrt = id
    this._peilung = null
    this._band = null
    this.select(id)
    this._resort()
  }

  /** Auswahl aufheben (kurzes Antippen). */
  entsperren() {
    this._gesperrt = null
    this._peilung = null
    this._band = null
    this.select(null)
    this._resort()
  }

  /** Ist gerade etwas festgehalten? */
  gesperrtesObjekt() {
    return this._gesperrt ? (this.ajna.getObjectById?.(this._gesperrt) || null) : null
  }

  /** Auswahl setzen und melden. */
  select(objectId) {
    const vorher = this._selectedId
    this._selectedId = objectId || null
    // Nur bei ECHTER Änderung melden — sonst spräche jede Neusortierung
    // denselben Namen noch einmal.
    if (this._selectedId !== vorher) {
      const rec = this._selectedId ? (this.ajna.getObjectById?.(this._selectedId) || null) : null
      try { this.onAuswahl?.(rec) } catch {}
    }
    for (const [id, r] of this._rows) r.el.classList.toggle('nb-selected', id === this._selectedId)
  }

  /** Pfeile gegen den aktuellen Kurs drehen — nur das, kein Neuaufbau. */
  setHeading(deg) {
    this._heading = Number.isFinite(deg) ? deg : 0
    for (const r of this._rows.values()) this._turnArrow(r)
  }

  _turnArrow(row) {
    row.arrowEl.style.transform = `rotate(${Math.round(row.bearing - this._heading)}deg)`
  }

  destroy() { this.setActive(false); this.container.replaceChildren() }

  // ── intern ────────────────────────────────────────────────────────────────

  _scheduleData() {
    if (!this._active || this._dataTimer) return
    this._dataTimer = setTimeout(() => { this._dataTimer = null; this._dataTick() }, DATA_THROTTLE_MS)
  }

  /** Top-N nach Distanz (Objekte ohne Position/getragene fliegen raus). */
  _collect() {
    const pos = this.getPosition?.()
    if (!pos || !Number.isFinite(pos.lat)) { this.onData?.({ pos: null, all: [] }); return { pos: null, list: [] } }
    // worldObjects: Kinder zugeklappter Sammelobjekte bleiben draussen.
    const list = worldObjects(this.ajna.getObjectList?.() || [])
      .filter(o => o && Number.isFinite(o.lat) && Number.isFinite(o.lon) && !o.carried_by)
      // Anwesenheiten gehören dazu — es sind Menschen in der Nähe, und die
      // sind interessanter als jede Laterne. Aber nur FREMDE und nur
      // frische: Die eigene stünde als Doppelgänger in der eigenen Liste,
      // eine veraltete wäre ein Gespenst an der letzten bekannten Stelle.
      .filter(o => String(o.type || '').toLowerCase() !== PRESENCE_TYPE
        || zeigeAnwesenheit(o, this._meineId()))
      // Inhaltsfilter wie in Karte und 3D-Szene — was der Nutzer ausgeblendet
      // hat, gehört auch nicht in die Liste. BEWUSST NUR dieser Filter: das
      // Agenten-Budget je Quelle und die Objekt-Sichtweite begrenzen, was die
      // SZENE zeichnen kann; die Liste ist gerade dann nützlich, wenn etwas
      // nicht sichtbar ist.
      .filter(o => !this.filters?.matches || this.filters.matches(o))
      .map(o => ({ o, d: distM(pos.lat, pos.lon, o.lat, o.lon) }))

    this.onData?.({ pos, all: [...list] })

    // Zwei Ordnungen, ein Datenstand: Beim Peilen entscheidet der Winkel zur
    // Blickrichtung (plus Entfernung), sonst allein die Entfernung.
    if (Number.isFinite(this._peilung)) {
      const rang = rangiereNachPeilung({
        origin: pos, kursGrad: this._peilung, objekte: list.map(e => e.o),
        ...(this._band || {}),
      })
      const kegel = this._band?.coneDeg ?? 180
      const nachId = new Map(list.map(e => [e.o.id, e.d]))
      list.length = 0
      // Was der Lichtkegel nicht trifft, ist nicht gemeint.
      for (const r of rang) if (r.winkelGrad <= kegel) list.push({ o: r.o, d: nachId.get(r.o.id) ?? r.entfernungM, winkel: r.winkelGrad })
    } else {
      list.sort((a, b) => a.d - b.d)
    }

    // Ein festgehaltenes Objekt bleibt oben — auch wenn es weiter weg ist als
    // alles andere. Sonst wandert die Auswahl beim nächsten Schritt aus dem
    // Bild, und der Knopf hätte nichts gebracht.
    // Nicht beim Peilen: Dann sucht man ein NEUES Ziel, und das alte dürfte
    // nicht dauerhaft gewinnen.
    if (this._gesperrt && !Number.isFinite(this._peilung)) {
      const i = list.findIndex(e => e.o.id === this._gesperrt)
      if (i > 0) list.unshift(list.splice(i, 1)[0])
    }
    list.splice(MAX_ROWS)
    return { pos, list }
  }

  // In-Place-Update: Texte/Distanzen/Buttons der DARGESTELLTEN Zeilen; Struktur
  // (neue/verschwundene Objekte in den Top-N) löst stattdessen ein Resort aus.
  _dataTick() {
    if (!this._active) return
    const { pos, list } = this._collect()
    if (!pos) return this._showEmpty(t('Warte auf Position …'))
    const ids = list.map(e => e.o.id)
    const structural = ids.length !== this._order.length || ids.some(id => !this._rows.has(id))
    const moved = this._lastSortPos && distM(this._lastSortPos.lat, this._lastSortPos.lon, pos.lat, pos.lon) > RESORT_MOVE_M
    if (structural || moved) return this._resort()
    for (const { o, d } of list) this._updateRow(this._rows.get(o.id), o, d, pos)
  }

  /** Kompletter Neuaufbau in sortierter Reihenfolge (Zeilen-Elemente werden
   *  wiederverwendet — appendChild VERSCHIEBT sie nur). */
  _resort() {
    if (!this._active) return
    const { pos, list } = this._collect()
    if (!pos) return this._showEmpty(t('Warte auf Position …'))
    if (!list.length) return this._showEmpty(Number.isFinite(this._peilung)
      ? t('Nichts in dieser Richtung.') : t('Keine Objekte in der Nähe.'))
    this._emptyEl.hidden = true
    this._lastSortPos = pos
    const keep = new Set(list.map(e => e.o.id))
    for (const [id, r] of this._rows) if (!keep.has(id)) { r.el.remove(); this._rows.delete(id) }
    for (const { o, d } of list) {
      let row = this._rows.get(o.id)
      if (!row) { row = this._buildRow(o); this._rows.set(o.id, row) }
      this._updateRow(row, o, d, pos)
      this._listEl.appendChild(row.el)   // in Sortierreihenfolge (verschiebt)
    }
    this._order = list.map(e => e.o.id)

    // Beim Peilen ansagen, was gerade vorn steht. Nur beim Peilen: Sonst
    // spräche die Liste bei jedem Schritt vor sich hin.
    if (Number.isFinite(this._peilung)) {
      const oben = this._order[0] || null
      if (oben !== this._obenGemeldet) {
        this._obenGemeldet = oben
        try { this.onOben?.(oben ? (this.ajna.getObjectById?.(oben) || null) : null) } catch {}
      }
    } else this._obenGemeldet = null
  }

  /** Eigenes Konto auf dem Ursprungs-Server — für „das bin ich selbst". */
  /** Own-account check per record — the account differs per server (AjnaManager.isOwn). */
  _meineId() {
    const ajna = this.ajna
    if (typeof ajna?.isOwn === 'function') return (o) => ajna.isOwn(o)
    try { return ajna.currentUser?.()?.id || '' } catch { return '' }
  }

  /**
   * Was in der Zeile steht.
   *
   * Bei einer Anwesenheit ist `name` immer „Anwesenheit" — der eigentliche
   * Name steht in `state.name`, den der SERVER einstempelt. Genau deshalb
   * ist er belastbar: Ein selbst gesetzter Name wäre eine Verkleidung.
   */
  static nameOf(o) {
    if (String(o.type || '').toLowerCase() === PRESENCE_TYPE) {
      return String(o.state?.name || '').trim() || t('Jemand')
    }
    return o.name || o.id
  }

  _buildRow(o) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'nb-row'
    el.dataset.objectId = o.id
    el.innerHTML = '<svg class="nb-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l6 17-6-4-6 4z"/></svg>'
      + '<span class="nb-text"><span class="nb-name"></span><span class="nb-sub"></span></span>'
      + '<span class="nb-dist"></span>'
    el.addEventListener('click', () => this.onPick?.(this.ajna.getObjectById?.(o.id) || o))
    if (o.id === this._selectedId) el.classList.add('nb-selected')
    const q = (c) => el.querySelector(c)
    return { el, arrowEl: q('.nb-arrow'), nameEl: q('.nb-name'), subEl: q('.nb-sub'), distEl: q('.nb-dist'), subSig: '', bearing: 0 }
  }

  _updateRow(row, o, d, pos) {
    if (!row) return
    row.nameEl.textContent = NearbyList.nameOf(o)
    row.distEl.textContent = distanceText(d)
    row.bearing = bearingDeg(pos, o)
    this._turnArrow(row)
    row.arrowEl.style.fill = `var(--ui-${this.filters?.modeOf?.(o) || 'all'})`
    // Bei einem Menschen steht statt der Art sein Karma — `anwesenheitsText`
    // liefert dafür fertige Sterne.
    const art = String(o.type || '').toLowerCase() === PRESENCE_TYPE
      ? anwesenheitsText(o).sterne
      : kindLabel(o)
    // Herkunft: in der Liste NUR Auffälligkeiten. Die meisten Einträge stammen
    // von Agents; ein grüner Haken an jedem wäre Rauschen, in dem die eine
    // Warnung untergeht.
    const prov = renderProvenanceBadge(this.filters, o, { onlyWarnings: true })
    const sig = `${art}|${o._origin || ''}|${prov}`
    if (sig === row.subSig) return
    row.subSig = sig
    // Die Art kommt bei unbekannten Typen roh vom Server — nie als HTML.
    row.subEl.innerHTML = escapeHtml(art) + renderServerBadge(this.ajna, o._origin) + prov
  }

  /** Hinweis statt Liste. Die alten Zeilen müssen weg — sonst stünden nach
   *  einem Filterwechsel ausgeblendete Objekte unter „Keine Objekte". */
  _showEmpty(text) {
    for (const r of this._rows.values()) r.el.remove()
    this._rows.clear()
    this._order = []
    if (this._obenGemeldet) { this._obenGemeldet = null; try { this.onOben?.(null) } catch {} }
    this._emptyEl.textContent = text
    this._emptyEl.hidden = false
  }

  _buildSkeleton() {
    this.container.classList.add('nb-container')
    this._emptyEl = document.createElement('div')
    this._emptyEl.className = 'nb-empty'
    this._emptyEl.textContent = t('Warte auf Position …')
    this._listEl = document.createElement('div')
    this._listEl.className = 'nb-list'
    this.container.append(this._emptyEl, this._listEl)
  }

  _injectStyles() {
    if (document.getElementById('nearby-list-style')) return
    const s = document.createElement('style')
    s.id = 'nearby-list-style'
    s.textContent = `
      .nb-empty { color: var(--ui-dim); text-align: center; padding: 28px 12px; font-size: 14px; }
      .nb-empty[hidden] { display: none; }
      .nb-row { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px;
        padding: 4px 12px 4px 8px; background: none; border: 0; border-bottom: 1px solid var(--ui-line);
        color: var(--ui-ink); font: inherit; text-align: left; cursor: pointer; }
      /* Das Ausgewählte steht schon groß in der Auswertung darüber. */
      .nb-row.nb-selected { display: none; }
      .nb-arrow { width: 22px; height: 22px; flex: none; }
      .nb-text { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
      .nb-name { font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .nb-sub { color: var(--ui-dim); font-size: 13px; }
      .nb-dist { font: 500 18px var(--ui-cond); white-space: nowrap; }
    `
    document.head.appendChild(s)
  }
}
