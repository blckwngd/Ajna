// QuickActions — Schnellzugriff-Knöpfe am unteren Bildschirmrand für das aktuell
// ANVISIERTE oder GELOCKTE Objekt (3D- und AR-Ansicht).
//
// Zeigt die ersten `max` Interaktionen aus DERSELBEN Liste wie das Kontextmenü
// (ObjectActions.actionsFor) — inklusive Auftrags-Status-Filter und
// Beschriftungen. Damit können Menü und Schnellzugriff nicht auseinanderlaufen.
//
// Reine Anzeige + Auslösen: den Fokus liefert der Aufrufer via setTarget(),
// die Wirkung läuft über den injizierten onAction-Callback.

export class QuickActions {
  /**
   * @param {{parent?:HTMLElement, getActions:(rec:object)=>Array<{key:string,label:string}>,
   *          onAction:(rec:object, key:string)=>void, max?:number}} opts
   */
  constructor({ parent = document.body, getActions, onAction, max = 3 } = {}) {
    this.parent = parent
    this.getActions = getActions
    this.onAction = onAction
    this.max = max
    this._el = null
    this._record = null
    this._sig = null
  }

  /**
   * Fokussiertes Objekt setzen (null → ausblenden). Darf pro Frame kommen: eine
   * Signatur aus ID + Aktionen + Auftrags-Status verhindert unnötige Rebuilds,
   * lässt aber Änderungen (z. B. offen → angenommen) sofort durch.
   */
  setTarget(record) {
    if (!record) { this._hide(); return }
    const actions = (this.getActions?.(record) || []).slice(0, this.max)
    if (!actions.length) { this._hide(); return }
    const sig = `${record.id}:${record.state?.call?.status || ''}:${actions.map(a => a.key).join(',')}`
    this._record = record
    if (sig === this._sig) return
    this._sig = sig
    this._render(record, actions)
  }

  _hide() {
    this._record = null
    this._sig = null
    if (this._el) this._el.style.display = 'none'
  }

  _ensure() {
    if (this._el) return this._el
    const el = document.createElement('div')
    el.className = 'ajna-quickactions'
    this.parent.appendChild(el)
    this._el = el
    return el
  }

  _render(record, actions) {
    const el = this._ensure()
    el.textContent = ''
    for (const [i, a] of actions.entries()) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = i ? 'sc-btn' : 'sc-btn sc-btn-primary'
      btn.textContent = a.label          // Nutzertext → textContent, kein HTML
      btn.title = a.label
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()             // nicht zusätzlich ins Objekt-Picking
        // Immer den AKTUELLEN Record nehmen: zwischen Rendern und Klick kann der
        // Fokus/Status gewechselt haben.
        const rec = this._record
        if (rec) this.onAction?.(rec, a.key)
      })
      // Verhindert, dass der Klick als Kamera-/Gaze-Interaktion durchschlägt.
      ;['pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach(t =>
        btn.addEventListener(t, ev => ev.stopPropagation()))
      el.appendChild(btn)
    }
    el.style.display = 'flex'
  }

  dispose() { this._el?.remove(); this._el = null; this._record = null; this._sig = null }
}
