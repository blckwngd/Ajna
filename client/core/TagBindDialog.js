// TagBindDialog — an unknown ArUco tag was tapped in the AR view
// (docs/marker.md, "Anlegen per Antippen"). Asks for the printed edge length
// and offers what fits the current state: a new object at this tag, binding
// the marked object to it (first tag, or extending its anchor), or ignoring
// the tag for this session. Plain DOM, resolves with the choice.

import { t } from './i18n.js'

export class TagBindDialog {
  /** @param {{parent?:HTMLElement}} o */
  constructor({ parent } = {}) {
    this.parent = parent || document.body
    this._root = null
  }

  get open() { return !!this._root }

  /**
   * @param {{id:number, dict:string, marked?:{name:string, hasAnchor:boolean, locked:boolean}|null, defaultMm?:number}} o
   * @returns {Promise<{action:'new'|'bind'|'extend'|'ignore'|'cancel', sizeM:number, name:string}>}
   */
  show({ id, dict, marked = null, defaultMm = 60 }) {
    if (this._root) this._close({ action: 'cancel' })
    return new Promise(resolve => {
      const root = document.createElement('div')
      root.className = 'tag-bind'
      Object.assign(root.style, {
        position: 'absolute', left: '12px', right: '12px', bottom: '10px', zIndex: '1020',
        background: 'var(--ui-panel)', color: 'var(--ui-ink)', borderRadius: '4px 16px 16px 4px', borderLeft: '6px solid var(--ui-tech)', padding: '14px',
        font: '15px/1.4 var(--ui-font)', pointerEvents: 'auto',
      })
      const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
      const btn = (cls, label, primary) => `<button type="button" class="sc-btn ${primary ? 'sc-btn-primary ' : ''}${cls}" style="flex:1 1 45%;--ui-accent:var(--ui-tech)">${esc(label)}</button>`
      let offer = btn('tb-new', t('Neues Objekt an diesem Tag'), true)
      if (marked) {
        if (!marked.hasAnchor) offer += btn('tb-bind', t('An „{name}“ binden', { name: marked.name }))
        else if (marked.locked) offer += btn('tb-extend', t('Verankerung von „{name}“ erweitern', { name: marked.name }))
        else offer += `<div style="flex:1 1 100%;opacity:.8">${esc(t('Zum Erweitern von „{name}“ einen bekannten Tag mit ins Bild nehmen.', { name: marked.name }))}</div>`
      }
      root.innerHTML =
        `<div style="font-weight:600;margin-bottom:6px">${esc(t('Unbekannter Tag'))} · ${esc(dict)} · ID ${id}</div>` +
        `<label style="display:flex;align-items:center;gap:8px;margin-bottom:6px">${esc(t('Kante (mm)'))}` +
        `<input class="tb-size" type="number" inputmode="decimal" min="10" max="1000" step="1" value="${defaultMm}" style="width:80px;min-height:40px;padding:6px 10px;border-radius:10px;border:1px solid var(--ui-line);background:var(--ui-field);color:var(--ui-ink);font:inherit"></label>` +
        `<label class="tb-name-row" style="display:flex;align-items:center;gap:8px;margin-bottom:8px">${esc(t('Name'))}` +
        `<input class="tb-name" type="text" value="${esc(t('Tag {id}', { id }))}" style="flex:1;min-height:40px;padding:6px 10px;border-radius:10px;border:1px solid var(--ui-line);background:var(--ui-field);color:var(--ui-ink);font:inherit"></label>` +
        `<div style="display:flex;flex-wrap:wrap;gap:8px">${offer}` +
        btn('tb-ignore', t('Ignorieren')) + btn('tb-cancel', t('Abbrechen')) + `</div>`
      this.parent.appendChild(root)
      this._root = root
      this._resolve = resolve
      const result = (action) => {
        const mm = parseFloat(root.querySelector('.tb-size')?.value)
        const sizeM = Number.isFinite(mm) && mm >= 10 ? mm / 1000 : defaultMm / 1000
        const name = (root.querySelector('.tb-name')?.value || '').trim() || t('Tag {id}', { id })
        this._close({ action, sizeM, name })
      }
      root.querySelector('.tb-new')?.addEventListener('click', () => result('new'))
      root.querySelector('.tb-bind')?.addEventListener('click', () => result('bind'))
      root.querySelector('.tb-extend')?.addEventListener('click', () => result('extend'))
      root.querySelector('.tb-ignore')?.addEventListener('click', () => result('ignore'))
      root.querySelector('.tb-cancel')?.addEventListener('click', () => result('cancel'))
    })
  }

  _close(res) {
    const r = this._resolve
    this._root?.remove(); this._root = null; this._resolve = null
    r?.(res)
  }
}
