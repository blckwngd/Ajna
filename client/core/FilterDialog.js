// Modal — pro registriertem Agent eine Sektion, in der der Spieler die
// gewünschten Layer per Checkbox aktiviert. Die Auswahl wird persistiert
// (localStorage via AgentFilters) und triggert via dessen Listener ein
// Re-Render in AR + Karte.
//
// Default-Verhalten: ist für eine Quelle noch keine Auswahl gesetzt,
// gilt "alles sichtbar" (kein Checkbox-State persistiert).
// Sobald der User INTERAGIERT (Häkchen setzt oder entfernt), persistieren
// wir die Auswahl explizit — auch "leeres Array" = "ausgeblendet".

import { t } from './i18n.js'
import { SCAN_MODES } from './scanModes.js'
import { klickDaneben } from './klickDaneben.js'
import { Toast } from './Toast.js'

const STYLE_ID = 'ajnaFilterDialogStyles'

/**
 * Which layers are selected after clicking one checkbox?
 *
 * THE "EVERYTHING" BOX IS NOT A LAYER BESIDE THE OTHERS, it is their sum.
 * `AgentFilters.matches()` returns "visible" the moment a selected layer has no
 * predicate. So while that box stayed ticked, unticking a single layer changed
 * the checkbox and changed NOTHING on screen. The other way round was just as
 * confusing: "everything" unticked while every layer below it stayed ticked.
 * Both directions are settled here:
 *
 *   everything on   → every layer on
 *   everything off  → every layer off
 *   one layer off   → "everything" drops with it
 *   last layer back on → "everything" comes back
 *
 * The sum layer is recognised by its MISSING PREDICATE, not by its name — it is
 * called "Alles", "Alle Schiffe" or "Adress-Lupe" depending on the agent. That
 * is the same test `matches()` applies.
 *
 * @param {{key: string, predicate?: object|null}[]} layers  the section's layers
 * @param {string[]|undefined} current  current selection; undefined = never
 *                                      configured, which means everything shows
 * @param {string} layerKey  the checkbox that was clicked
 * @returns {string[]} the new selection
 */
export function nextSelection(layers, current, layerKey) {
  const alle = Array.isArray(layers) ? layers : []
  const allKeys = alle.map(l => l.key)
  const summeKeys = alle.filter(l => !l.predicate).map(l => l.key)

  // Noch nie konfiguriert heisst "alles sichtbar" — dann sind alle Haekchen
  // gesetzt, und der Klick geht von diesem Zustand aus.
  const aktiv = current === undefined ? allKeys : (current || [])
  const warAn = aktiv.includes(layerKey)

  if (summeKeys.includes(layerKey)) return warAn ? [] : [...allKeys]
  if (warAn) return aktiv.filter(k => k !== layerKey && !summeKeys.includes(k))

  const next = [...aktiv, layerKey]
  const einzelne = allKeys.filter(k => !summeKeys.includes(k))
  return einzelne.every(k => next.includes(k)) ? [...allKeys] : next
}

export class FilterDialog {
  /**
   * @param {{ajna: import('./AjnaManager.js').AjnaManager, filters: import('./AgentFilters.js').AgentFilters}} opts
   */
  constructor({ ajna, filters } = {}) {
    this.ajna = ajna
    this.filters = filters
    this._backdrop = null
    this._injectStyles()
  }

  async open() {
    if (!this.ajna?.isLoggedIn()) {
      this._toast ??= new Toast()
      this._toast.show(t('Bitte anmelden — die Inhalte kommen vom Server.'), { title: t('Filter') })
      return
    }
    try {
      await this.filters.refreshManifests()
    } catch (err) {
      console.warn('[filter-dialog] manifest refresh:', err?.message || err)
    }
    this._mount()
    this._render()
  }

  close() {
    this._backdrop?.remove()
    this._backdrop = null
  }

  // ───────────────────────────────────────────────────────────────────

  _mount() {
    if (this._backdrop) return
    const bd = document.createElement('div')
    bd.className = 'ajna-filter-backdrop'
    klickDaneben(bd, () => this.close())

    const dlg = document.createElement('div')
    dlg.className = 'ajna-filter-dialog ui-sheet'
    dlg.setAttribute('role', 'dialog')
    dlg.innerHTML = `
      <div class="ui-head">
        <h3>${t('Inhalte filtern')}</h3>
        <button type="button" class="filter-close" aria-label="${t('Schließen')}">✕</button>
      </div>
      <p class="filter-desc">
        Für jeden Agent kannst du auswählen, welche Layer du sehen willst.
        Solange keine Auswahl getroffen ist, gilt <em>alles sichtbar</em>.
        Änderungen wirken sofort und werden im Browser gespeichert.
      </p>
      <div class="filter-modes" data-role="modes" role="group"></div>
      <div class="filter-list" data-role="list"></div>
    `
    bd.appendChild(dlg)
    document.body.appendChild(bd)
    this._backdrop = bd

    dlg.querySelector('.filter-close').addEventListener('click', () => this.close())
  }

  _render() {
    const bd = this._backdrop
    if (!bd) return
    this._renderModes(bd.querySelector('[data-role="modes"]'))
    const list = bd.querySelector('[data-role="list"]')
    list.innerHTML = ''

    const sources = this.filters.getSources()
    if (sources.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'filter-empty'
      empty.textContent = t('Keine Quelle hat sich angemeldet. Ohne laufende Agents gibt es nichts zu filtern.')
      list.appendChild(empty)
      return
    }

    for (const src of sources) {
      list.appendChild(this._renderSource(src))
    }
  }

  /** Scanner presets: narrow everything to one theme, on top of the choices below. */
  _renderModes(box) {
    box.replaceChildren(...SCAN_MODES.map(m => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = t(m.label)
      b.style.setProperty('--m', `var(--ui-${m.key})`)
      b.setAttribute('aria-pressed', String(this.filters.getMode() === m.key))
      b.addEventListener('click', () => { this.filters.setMode(m.key); this._renderModes(box) })
      return b
    }))
  }

  _renderSource(src) {
    const card = document.createElement('div')
    card.className = 'filter-card'

    const header = document.createElement('div')
    header.className = 'filter-card-head'
    const title = document.createElement('strong')
    title.textContent = src.agent_name || src.source
    header.appendChild(title)
    const meta = document.createElement('span')
    meta.className = 'filter-card-meta'
    meta.textContent = src.source
    header.appendChild(meta)
    card.appendChild(header)

    if (src.description) {
      const desc = document.createElement('div')
      desc.className = 'filter-card-desc'
      desc.textContent = src.description
      card.appendChild(desc)
    }

    const layersWrap = document.createElement('div')
    layersWrap.className = 'filter-layers'

    const selected = this.filters.getSelection(src.source)
    const layers = src.layers || []
    if (layers.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'filter-empty-inline'
      empty.textContent = '(keine Layer angeboten)'
      layersWrap.appendChild(empty)
    }

    for (const layer of layers) {
      const id = `filter-${src.source}-${layer.key}`
      const row = document.createElement('label')
      row.className = 'filter-layer'
      row.htmlFor = id

      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.id = id
      // checked, wenn (selected undefined → default alles sichtbar = alles checked)
      //              oder (selected enthält diesen key)
      cb.checked = (selected === undefined) || (Array.isArray(selected) && selected.includes(layer.key))
      cb.addEventListener('change', () => this._handleToggle(src, layer.key))

      const lbl = document.createElement('span')
      lbl.textContent = layer.label || layer.key

      row.appendChild(cb)
      row.appendChild(lbl)
      layersWrap.appendChild(row)
    }

    card.appendChild(layersWrap)

    // "Zurücksetzen"-Button für die Card — entfernt die Custom-Auswahl,
    // fällt zurück auf Default = alles sichtbar.
    if (selected !== undefined) {
      const reset = document.createElement('button')
      reset.className = 'filter-reset'
      reset.textContent = t('Zurücksetzen (alles anzeigen)')
      reset.addEventListener('click', () => {
        this.filters.clearSelection(src.source)
        this._render()
      })
      card.appendChild(reset)
    }

    return card
  }

  /** Ein Häkchen umlegen — Regeln siehe `nextSelection` oben. */
  _handleToggle(src, layerKey) {
    const next = nextSelection(src.layers, this.filters.getSelection(src.source), layerKey)
    this.filters.setSelection(src.source, next)
    // Card neu rendern (Reset-Button erscheint/verschwindet je nach Setzungs-Status).
    this._render()
  }

  _injectStyles() {
    if (document.getElementById(STYLE_ID)) return
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = `
      .ajna-filter-backdrop {
        --ui-accent: var(--ui-info);
        position: fixed; inset: 0;
        background: var(--ui-scrim);
        z-index: 4300;
        display: flex; align-items: center; justify-content: center;
      }
      .ajna-filter-dialog {
        background: var(--ui-panel);
        color: var(--ui-ink);
        border: 1px solid var(--ui-line);
        border-radius: 4px 12px 12px 4px;
        box-shadow: 0 12px 48px var(--ui-shadow);
        font: 13.5px ui-monospace, Menlo, Consolas, monospace;
        width: 580px; max-width: 92vw;
        max-height: 88vh; overflow: auto;
        padding: 16px 18px;
      }
      .ajna-filter-dialog .filter-modes { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
      .ajna-filter-dialog .filter-modes button {
        min-height: 40px; padding: 0 14px; border-radius: 20px; cursor: pointer; font: inherit;
        background: none; border: 1.5px solid var(--m); color: inherit;
      }
      .ajna-filter-dialog .filter-modes button[aria-pressed="true"] { background: var(--m); color: var(--ui-on); font-weight: 600; }
      .ajna-filter-dialog .filter-desc {
        margin: 0 0 12px;
        font-size: 13px; color: var(--ui-dim); line-height: 1.5;
      }
      .ajna-filter-dialog .filter-empty {
        font-size: 13px; color: var(--ui-dim); font-style: italic;
        padding: 12px; text-align: center;
      }
      .ajna-filter-dialog .filter-empty-inline {
        font-size: 13px; color: var(--ui-dim); font-style: italic;
      }

      .ajna-filter-dialog .filter-card {
        background: var(--ui-panel);
        border-radius: 4px 12px 12px 4px;
        padding: 10px 12px;
        margin-bottom: 8px;
        border-left: 5px solid var(--ui-accent);
      }
      .ajna-filter-dialog .filter-card-head {
        display: flex; align-items: baseline; gap: 8px;
        margin-bottom: 4px;
      }
      .ajna-filter-dialog .filter-card-head strong {
        font-size: 14px; color: var(--ui-ink);
      }
      .ajna-filter-dialog .filter-card-meta {
        font-size: 12.5px; color: var(--ui-dim);
      }
      .ajna-filter-dialog .filter-card-desc {
        font-size: 13px; color: var(--ui-dim); margin-bottom: 8px;
      }

      .ajna-filter-dialog .filter-layers {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 4px 16px;
      }
      .ajna-filter-dialog .filter-layer {
        display: flex; align-items: center; gap: 6px;
        cursor: pointer;
        padding: 2px 0;
      }
      .ajna-filter-dialog .filter-layer:hover { color: var(--ui-accent); }

      .ajna-filter-dialog .filter-reset {
        margin-top: 8px;
        background: transparent; color: var(--ui-dim);
        border: 1px solid var(--ui-line); border-radius: 20px; min-height: 40px;
        padding: 4px 14px; cursor: pointer;
        font: inherit; font-size: 13px;
      }
      .ajna-filter-dialog .filter-reset:hover { color: var(--ui-ink); }

    `
    document.head.appendChild(style)
  }
}
