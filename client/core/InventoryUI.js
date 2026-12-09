// InventoryUI — Inventar-Fenster (Karte + AR), im Stil klassischer Rollenspiel-
// Inventare. Zeigt zwei Bereiche:
//   • Gegenstände — Welt-Objekte, die der User trägt (carried_by = ich). Icon =
//     dasselbe Emoji wie auf der Karte. Aktionen je Item: Untersuchen,
//     Bearbeiten (Standard-Editor), Platzieren (zurück in die Welt), Löschen.
//   • Geräte — verbundene BLE-Geräte (Wand/UWB) als synthetische Kacheln mit
//     Status + gerätespezifischen Aktionen (vom Host über getDevices geliefert).
//
// Platzieren: Item wählen → „Platzieren" ruft onPlace(record) (Host schaltet in
// den Tipp-Modus: nächster Tipp auf Karte/AR-Boden setzt das Objekt). Zusätzlich
// ist jede Item-Kachel ein Drag&Drop-Quell-Element (Desktop) — der Host lauscht
// auf 'drop' und liest die Objekt-ID aus dataTransfer (DRAG_MIME).
//
// Selbst-enthaltend: erzeugt einen schwebenden 🎒-Button + das Overlay-Fenster
// und injiziert eigenes CSS. Der Host reicht nur Callbacks herein.

import { iconOf } from './Appearance.js'
import { getFabBar } from './FabBar.js'
import { t } from './i18n.js'
import { klickDaneben } from './klickDaneben.js'

export const DRAG_MIME = 'application/x-ajna-inventory-item'

const iconFor = (obj) => iconOf(obj)

/**
 * Wann sind zwei Gegenstände DASSELBE — und dürfen aufeinander?
 *
 * Nicht über einen Merker am Objekt, sondern über das, was es ist: Server,
 * Name, Typ und Aussehen. Wer davon in einem Stück abweicht, bildet einen
 * eigenen Stapel.
 *
 * DER SERVER STEHT VORNE, und das ist keine Feinheit: Bei mehreren verbundenen
 * Servern trägt jedes Objekt eine zusammengesetzte ID (`<server>:<id>`). Zwei
 * gleichnamige Diamanten von zwei Servern sind zwei verschiedene Dinge — man
 * kann sie nicht gemeinsam ablegen, denn jeder gehört in seine eigene Welt.
 *
 * NICHT im Schlüssel: `state`. Dort steht Instanz-Eigenes (der Director legt
 * eine `spawn_id` je Stück an), und darauf zu vergleichen hiesse, dass nie
 * etwas stapelt.
 */
export const stapelSchluessel = (rec) => JSON.stringify([
  rec?._origin || '',
  rec?.name || '',
  rec?.type || '',
  rec?.appearance?.gltf || '',
  rec?.appearance?.emoji || '',
  rec?.appearance?.color || '',
])

/**
 * Inventar in Stapel zerlegen — Reihenfolge bleibt die des ersten Fundes,
 * damit die Kacheln nicht bei jedem Aufnehmen springen.
 *
 * @returns {Array<{schluessel: string, rep: object, mitglieder: object[]}>}
 */
export function gruppiereStapel(items) {
  const nach = new Map()
  for (const rec of items || []) {
    const k = stapelSchluessel(rec)
    if (!nach.has(k)) nach.set(k, { schluessel: k, rep: rec, mitglieder: [] })
    nach.get(k).mitglieder.push(rec)
  }
  return [...nach.values()]
}

export class InventoryUI {
  /**
   * @param {{
   *   ajna: import('./AjnaManager.js').AjnaManager,
   *   editorUI?: object,
   *   onExamine?: (record:object)=>void,
   *   onPlace?: (record:object)=>void,
   *   getDevices?: ()=>Array<{key:string,name:string,emoji:string,connected:boolean,actions?:Array<{label:string,run:()=>void,danger?:boolean}>}>,
   * }} opts
   */
  constructor({ ajna, editorUI = null, onExamine = null, onPlace = null, getDevices = null, container = null } = {}) {
    this.ajna = ajna
    this.editorUI = editorUI
    this.onExamine = onExamine
    this.onPlace = onPlace
    this.getDevices = getDevices
    // FAB + Fenster in den View-Container hängen (nicht document.body): so
    // blendet die Shell sie mit dem inaktiven Tab aus (.shell-view display:none)
    // — sonst gäbe es doppelte 🎒-Buttons (map- + ar-Bundle laufen parallel).
    this.container = container || document.body
    this._open = false
    this._selectedId = null
    this._quantityAsk = null   // { rec } while "wie viele ablegen?" is shown
    this._injectStyles()
    this._buildDom()
    // Live-Refresh: Inventar ändert sich, sobald Objekte auf-/abgelegt werden.
    this._unsub = ajna.onObjectsChanged?.(() => { if (this._open) this._render() }) || null
  }

  toggle() { this._open ? this.close() : this.open() }
  open()  { this._open = true;  this.root.hidden = false; this._render() }
  close() { this._open = false; this.root.hidden = true; this._selectedId = null; this._quantityAsk = null }
  /** Neu zeichnen, falls offen (z. B. nach Geräte-Statuswechsel). */
  refresh() { if (this._open) this._render() }

  // ── DOM ──────────────────────────────────────────────────────────────
  _buildDom() {
    // Schwebender Öffnen-Button
    this.fab = document.createElement('button')
    this.fab.className = 'ajna-inv-fab'
    this.fab.type = 'button'
    this.fab.title = 'Inventar'
    this.fab.textContent = '🎒'
    this.container.appendChild(this.fab)
    this.fab.addEventListener('click', () => this.toggle())
    // In der Leiste am rechten Rand, mit den übrigen Knöpfen (FabBar).
    this._fabUnreg = getFabBar().register({
      id: 'inventory', el: this.fab, label: 'Inventar', hotkey: 'i',
      toggle: () => this.toggle(), close: () => this.close(),
    })

    // Overlay-Fenster
    this.root = document.createElement('div')
    this.root.className = 'ajna-inv-overlay'
    this.root.hidden = true
    this.root.innerHTML = `
      <div class="ajna-inv-window" role="dialog" aria-label="Inventar">
        <div class="ajna-inv-head">
          <span class="ajna-inv-title">🎒 Inventar</span>
          <button type="button" class="ajna-inv-close" title="Schließen">✕</button>
        </div>
        <div class="ajna-inv-body">
          <div class="ajna-inv-section-label">Gegenstände</div>
          <div class="ajna-inv-grid" data-role="items"></div>
          <div class="ajna-inv-section-label" data-role="devices-label">Geräte</div>
          <div class="ajna-inv-grid" data-role="devices"></div>
        </div>
        <div class="ajna-inv-foot" data-role="foot" hidden></div>
      </div>`
    // Klick auf den dunklen Rand schließt.
    klickDaneben(this.root, () => this.close())
    this.root.querySelector('.ajna-inv-close').addEventListener('click', () => this.close())
    this.container.appendChild(this.root)
    this._itemsEl = this.root.querySelector('[data-role="items"]')
    this._devicesEl = this.root.querySelector('[data-role="devices"]')
    this._devicesLabel = this.root.querySelector('[data-role="devices-label"]')
    this._footEl = this.root.querySelector('[data-role="foot"]')
  }

  // ── Render ───────────────────────────────────────────────────────────
  _render() {
    const items = this.ajna.inventoryItems?.() || []
    this._itemsEl.innerHTML = ''
    if (!items.length) {
      const empty = document.createElement('div')
      empty.className = 'ajna-inv-empty'
      empty.textContent = 'Inventar leer — Objekte über „Einsammeln" aufnehmen.'
      this._itemsEl.appendChild(empty)
    } else {
      // ALLES STAPELT, was dasselbe IST — eine Kachel mit ×N-Badge.
      //
      // Früher entschied ein Merker `state.stackable`, den nur der Director an
      // Diamanten setzte. Der Merker sagt aber nichts darüber, ob zwei Dinge
      // austauschbar sind; das sagt, was sie sind. Also entscheidet der
      // Schlüssel (siehe `stapelSchluessel`), und `stackable` wird nicht mehr
      // gebraucht.
      //
      // In der Praxis ändert das für zufällig benannte Items nichts: Der
      // Director gibt jedem einen eigenen Namen, also stapelt sich da auch
      // nichts — richtig so. Nur was WIRKLICH gleich heißt und gleich aussieht,
      // kommt zusammen. Diamanten heißen alle „Diamant".
      for (const stapel of gruppiereStapel(items)) {
        this._itemsEl.appendChild(this._itemTile(stapel.rep, stapel.mitglieder.length))
      }
    }

    // Geräte-Kacheln (optional)
    const devices = this.getDevices?.() || []
    this._devicesLabel.hidden = devices.length === 0
    this._devicesEl.hidden = devices.length === 0
    this._devicesEl.innerHTML = ''
    for (const d of devices) this._devicesEl.appendChild(this._deviceTile(d))

    // THE QUESTION SURVIVES A REDRAW. Objects change several times a second
    // on a busy server (realtime; measured 4×/s on the phone, 07.12.2026), and
    // every change redrew the footer — "wie viele ablegen?" flashed up and was
    // gone before anyone could answer. While the question is open, only its
    // bounds follow the stack; it closes itself when the stack is gone.
    if (this._quantityAsk) {
      const stapel = this._stapelVon(this._quantityAsk.rec)
      const eingabe = this._footEl.querySelector('.ajna-inv-menge')
      if (stapel.length > 1 && eingabe) {
        eingabe.max = String(stapel.length)
        const von = this._footEl.querySelector('.ajna-inv-von')
        if (von) von.textContent = `von ${stapel.length}`
        return
      }
      this._quantityAsk = null
    }
    // Fußzeile für die aktuelle Auswahl aktualisieren.
    this._renderFoot()
  }

  _itemTile(rec, count = 1) {
    const tile = document.createElement('div')
    tile.className = 'ajna-inv-slot' + (rec.id === this._selectedId ? ' selected' : '')
    tile.draggable = true
    tile.title = count > 1 ? `${rec.name || rec.id} ×${count}` : (rec.name || rec.id)
    const badge = count > 1 ? `<span class="ajna-inv-badge">×${count}</span>` : ''
    tile.innerHTML = `<span class="ajna-inv-emoji">${iconFor(rec)}</span><span class="ajna-inv-name"></span>${badge}`
    tile.querySelector('.ajna-inv-name').textContent = rec.name || rec.id
    tile.addEventListener('click', () => {
      this._selectedId = this._selectedId === rec.id ? null : rec.id
      this._render()
    })
    // Drag&Drop-Quelle (Desktop): Objekt-ID + Klartext.
    tile.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(DRAG_MIME, rec.id)
      e.dataTransfer.setData('text/plain', rec.id)
      e.dataTransfer.effectAllowed = 'move'
    })
    return tile
  }

  /** Alle Stücke, die mit diesem auf einem Stapel liegen (inkl. es selbst). */
  _stapelVon(rec) {
    const k = stapelSchluessel(rec)
    return (this.ajna.inventoryItems?.() || []).filter(r => stapelSchluessel(r) === k)
  }

  /**
   * „Wie viele?" — als Zeile in der Fußzeile, nicht als eigenes Fenster.
   *
   * Ein Modal über dem Inventar wäre ein zweiter Deckel über dem ersten; hier
   * bleibt sichtbar, WORAUS man wählt. Vorbelegt ist der ganze Stapel: Wer alles
   * ablegen will — der häufigere Fall — drückt einmal.
   */
  _frageMenge(rec, stapel) {
    this._quantityAsk = { rec }
    const foot = this._footEl
    foot.innerHTML = ''
    foot.hidden = false

    const label = document.createElement('div')
    label.className = 'ajna-inv-foot-name'
    label.textContent = `${rec.name || rec.id} — wie viele ablegen?`
    foot.appendChild(label)

    const zeile = document.createElement('div')
    zeile.className = 'ajna-inv-foot-actions'

    const eingabe = document.createElement('input')
    eingabe.type = 'number'
    eingabe.className = 'ajna-inv-menge'
    eingabe.min = '1'
    eingabe.max = String(stapel.length)
    eingabe.value = String(stapel.length)
    zeile.appendChild(eingabe)

    const von = document.createElement('span')
    von.className = 'ajna-inv-von'
    von.textContent = `von ${stapel.length}`
    zeile.appendChild(von)

    const los = document.createElement('button')
    los.type = 'button'
    los.className = 'ajna-inv-act'
    los.textContent = '📍 Platzieren'
    const ablegen = () => {
      // The stack as it is NOW — pieces may have come or gone while asking.
      const aktuell = this._stapelVon(rec)
      if (!aktuell.length) { this.close(); return }
      // Begrenzen statt ablehnen: Wer 99 tippt, meint „alle“.
      const n = Math.max(1, Math.min(aktuell.length, Math.round(Number(eingabe.value) || 1)))
      this.close()
      this.onPlace?.(rec, aktuell.slice(0, n).map(r => r.id))
    }
    los.addEventListener('click', ablegen)
    eingabe.addEventListener('keydown', (e) => { if (e.key === 'Enter') ablegen() })
    zeile.appendChild(los)

    const ab = document.createElement('button')
    ab.type = 'button'
    ab.className = 'ajna-inv-act'
    ab.textContent = 'Abbrechen'
    ab.addEventListener('click', () => { this._quantityAsk = null; this._renderFoot() })
    zeile.appendChild(ab)

    foot.appendChild(zeile)
    eingabe.focus()
    eingabe.select?.()
  }

  _deviceTile(d) {
    const tile = document.createElement('div')
    tile.className = 'ajna-inv-slot device' + (d.connected ? '' : ' offline')
    tile.title = d.name
    tile.innerHTML = `
      <span class="ajna-inv-emoji">${d.emoji || '🔧'}</span>
      <span class="ajna-inv-name"></span>
      <span class="ajna-inv-status">${d.connected ? 'verbunden' : 'getrennt'}</span>`
    tile.querySelector('.ajna-inv-name').textContent = d.name
    tile.addEventListener('click', () => {
      this._selectedId = this._selectedId === `dev:${d.key}` ? null : `dev:${d.key}`
      this._render()
    })
    return tile
  }

  // Aktionsleiste für die aktuelle Auswahl (Item oder Gerät).
  _renderFoot() {
    const foot = this._footEl
    foot.innerHTML = ''
    if (!this._selectedId) { foot.hidden = true; return }

    let name = ''
    let actions = []
    if (this._selectedId.startsWith('dev:')) {
      const d = (this.getDevices?.() || []).find(x => `dev:${x.key}` === this._selectedId)
      if (!d) { this._selectedId = null; foot.hidden = true; return }
      name = d.name
      actions = (d.actions || []).map(a => ({ label: a.label, danger: a.danger, run: () => { a.run?.(); } }))
    } else {
      const rec = (this.ajna.inventoryItems?.() || []).find(r => r.id === this._selectedId)
      if (!rec) { this._selectedId = null; foot.hidden = true; return }
      const stapel = this._stapelVon(rec)
      name = stapel.length > 1 ? `${rec.name || rec.id} ×${stapel.length}` : (rec.name || rec.id)
      actions = [
        { label: '🔍 Untersuchen', run: () => this.onExamine?.(rec) },
        { label: '✏️ Bearbeiten', run: () => { this.editorUI?.fillEditor?.(rec); this.close() } },
        // EIN STÜCK FRAGT NICHT. Eine Mengenabfrage mit genau einer möglichen
        // Antwort ist keine Frage, sondern ein Klick zu viel.
        { label: '📍 Platzieren', run: () => {
          if (stapel.length > 1) this._frageMenge(rec, stapel)
          else { this.close(); this.onPlace?.(rec, [rec.id]) }
        } },
        { label: '🗑 Löschen', danger: true, run: () => this._delete(rec) },
      ]
    }

    const label = document.createElement('div')
    label.className = 'ajna-inv-foot-name'
    label.textContent = name
    foot.appendChild(label)
    const bar = document.createElement('div')
    bar.className = 'ajna-inv-foot-actions'
    for (const a of actions) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ajna-inv-act' + (a.danger ? ' danger' : '')
      b.textContent = a.label
      b.addEventListener('click', () => a.run())
      bar.appendChild(b)
    }
    foot.appendChild(bar)
    foot.hidden = false
  }

  async _delete(rec) {
    if (!window.confirm(`"${rec.name || rec.id}" wirklich löschen?`)) return
    try { await this.ajna.deleteObject(rec.id); this._selectedId = null; this._render() }
    catch (err) { alert(t('Löschen fehlgeschlagen: {grund}', { grund: err?.message || err })) }
  }

  dispose() { try { this._unsub?.() } catch {} ; try { this._dragCleanup?.() } catch {} ; try { this._fabUnreg?.() } catch {} ; this.root?.remove(); this.fab?.remove() }

  // ── CSS ──────────────────────────────────────────────────────────────
  _injectStyles() {
    if (document.getElementById('ajna-inv-styles')) return
    const bottom = 'calc(var(--tabbar-height, 0px) + var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 16px)'
    const s = document.createElement('style')
    s.id = 'ajna-inv-styles'
    s.textContent = `
      .ajna-inv-fab {
        position: fixed; right: 16px; bottom: ${bottom}; z-index: 4000;
        width: 52px; height: 52px; border-radius: 50%; border: 1px solid #3a3a44;
        background: rgba(24,24,30,0.94); color: #fff; font-size: 24px; cursor: pointer;
        box-shadow: 0 3px 12px rgba(0,0,0,0.4);
      }
      .ajna-inv-fab:active { transform: scale(0.96); }
      .ajna-inv-overlay {
        position: fixed; inset: 0; z-index: 5500; display: flex;
        align-items: center; justify-content: center;
        background: rgba(0,0,0,0.5); padding: 16px;
        padding-bottom: calc(16px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
      }
      /* Höhere Spezifität als die Basisregel, sonst überstimmt display:flex das
         hidden-Attribut → Fenster wäre immer offen und ließe sich nicht schließen. */
      .ajna-inv-overlay[hidden] { display: none; }
      .ajna-inv-window {
        width: min(560px, 96vw); max-height: 82vh; display: flex; flex-direction: column;
        background: linear-gradient(180deg, #23242c, #1a1b21);
        border: 2px solid #4a3f2e; border-radius: 12px; color: #e8e6df;
        box-shadow: 0 10px 40px rgba(0,0,0,0.6); overflow: hidden;
        font: 14px system-ui, sans-serif;
      }
      .ajna-inv-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 10px 14px; background: rgba(74,63,46,0.35);
        border-bottom: 1px solid #4a3f2e;
      }
      .ajna-inv-title { font-weight: 700; letter-spacing: 0.3px; }
      .ajna-inv-close {
        background: none; border: none; color: #bbb; font-size: 18px; cursor: pointer;
      }
      .ajna-inv-body { padding: 12px 14px; overflow-y: auto; }
      .ajna-inv-section-label {
        font-size: 11px; text-transform: uppercase; letter-spacing: 0.6px;
        color: #b9a77f; margin: 4px 0 8px;
      }
      .ajna-inv-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(78px, 1fr));
        gap: 8px; margin-bottom: 12px;
      }
      .ajna-inv-slot {
        position: relative;
        display: flex; flex-direction: column; align-items: center; gap: 4px;
        padding: 8px 4px; min-height: 78px; cursor: pointer; user-select: none;
        background: rgba(255,255,255,0.04); border: 1px solid #3a3a44; border-radius: 8px;
        text-align: center;
      }
      .ajna-inv-badge {
        position: absolute; top: 3px; right: 4px;
        background: #c9a24b; color: #1a1a1a; font: 700 10px/15px system-ui, sans-serif;
        border-radius: 8px; padding: 0 5px; min-width: 15px;
      }
      .ajna-inv-slot:hover { background: rgba(255,255,255,0.08); }
      .ajna-inv-slot.selected { border-color: #c9a24b; box-shadow: 0 0 0 1px #c9a24b inset; }
      .ajna-inv-slot.device.offline { opacity: 0.55; }
      .ajna-inv-emoji { font-size: 30px; line-height: 1; }
      .ajna-inv-name {
        font-size: 11px; line-height: 1.15; max-width: 100%;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;
      }
      .ajna-inv-status { font-size: 9px; color: #9a9; }
      .ajna-inv-empty { color: #8a8a90; font-size: 13px; padding: 12px 4px; }
      .ajna-inv-foot {
        border-top: 1px solid #4a3f2e; padding: 10px 14px; background: rgba(0,0,0,0.25);
      }
      .ajna-inv-foot-name { font-weight: 600; margin-bottom: 8px; }
      .ajna-inv-foot-actions { display: flex; flex-wrap: wrap; gap: 8px; }
      .ajna-inv-act {
        padding: 7px 11px; border-radius: 8px; border: 1px solid #3a3a44;
        background: rgba(255,255,255,0.06); color: #e8e6df; font-size: 13px; cursor: pointer;
      }
      .ajna-inv-act:hover { background: rgba(255,255,255,0.12); }
      .ajna-inv-act.danger { border-color: #7a3a3a; color: #f2b8b8; }
      .ajna-inv-menge { width: 72px; padding: 6px 8px; border-radius: 8px;
        border: 1px solid #3a3a44; background: rgba(0,0,0,.35); color: #eaeaea;
        font: inherit; text-align: right; }
      .ajna-inv-von { align-self: center; opacity: .7; margin-right: 4px; }
    `
    document.head.appendChild(s)
  }
}
