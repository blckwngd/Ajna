// TargetPanel — the read-out of one object, below the scope and on the map: what is this, how far, which
// way, what does it measure, and what can I do with it.
//
// It is rebuilt only when the TARGET or its set of actions changes; values are
// written in place. Otherwise a button could be replaced under the finger.

import { t } from './i18n.js'
import { inSprache } from './Sprachwahl.js'
import { PRESENCE_TYPE, anwesenheitsText } from './PresenceService.js'
import { renderServerBadge } from './ServerBadge.js'
import { provenanceInfo, renderProvenanceBadge } from './Provenance.js'
import { wikiLinkOf } from './wikiLinks.js'
import { NearbyList, kindLabel } from './NearbyList.js'
import { readingsFor, ageText } from './scanReadings.js'
import { textureOf } from './Appearance.js'
import { describeRequires } from './InteractionReply.js'
import { isContainer, isExpanded } from './containers.js'

const MAX_ACTIONS = 3
/** Every record offers it; here it is the "Details" button. */
const isExamine = (a) => ['examine', 'untersuchen'].includes(String(a?.key || '').toLowerCase())

export class TargetPanel {
  /**
   * @param {{ajna:object, container:HTMLElement, actions:object, filters:object|null,
   *          onShowOnMap?:(rec:object)=>void, onScan?:(rec:object)=>void,
   *          onMore?:(rec:object, button:HTMLElement)=>void, onEdit?:(rec:object)=>void,
   *          onRelease:()=>void}} opts   a button appears only for a given callback
   */
  constructor({ ajna, container, actions, filters = null, onShowOnMap, onScan, onMore, onEdit, onRelease }) {
    Object.assign(this, { ajna, container, actions, filters, onShowOnMap, onScan, onMore, onEdit, onRelease })
    this._sig = ''
    this.clear('')
  }

  /** No target: one line that says what to do. */
  clear(hint) {
    const sig = `hint|${hint}`
    if (sig === this._sig) return
    this._sig = sig
    this._id = null
    this.container.className = 'sc-target sc-target-empty'
    this.container.textContent = hint
  }

  /** @param {{distanceM:number, bearing:number, locked:boolean}} rel */
  show(rec, rel) {
    const acts = (this.actions?.actionsFor?.(rec) || []).filter(a => !isExamine(a)).slice(0, MAX_ACTIONS)
    const owner = this.ajna.isOwn?.(rec) === true
    const canPick = this.actions?.canCollect?.(rec) === true
    const fold = isContainer(rec) ? (isExpanded(rec) ? 'close' : 'open') : ''
    const wiki = wikiLinkOf(rec)
    const image = textureOf(rec)
    const sig = JSON.stringify([rec.id, rel.locked, owner, canPick, fold, wiki, image, acts])
    if (sig !== this._sig) { this._sig = sig; this._id = rec.id; this._build({ acts, owner, canPick, fold, wiki, image, locked: rel.locked }) }
    this._fill(rec, rel)
  }

  _build({ acts, owner, canPick, fold, wiki, image, locked }) {
    this.container.className = 'sc-target'
    this.container.innerHTML = `
      <div class="sc-t-head">
        <div class="sc-t-title"><h2></h2><div class="sc-t-sub"></div></div>
        <div class="sc-t-origin"></div>
      </div>
      <div class="sc-t-values"></div>
      <a class="sc-t-image" target="_blank" rel="noopener" hidden><img alt="" loading="lazy"></a>
      <p class="sc-t-desc"></p>
      <div class="sc-t-actions"></div>`
    const q = (s) => this.container.querySelector(s)
    this._el = { name: q('h2'), sub: q('.sc-t-sub'), origin: q('.sc-t-origin'), values: q('.sc-t-values'), desc: q('.sc-t-desc') }
    // `textureOf` only lets https addresses through.
    if (image && locked) {
      const a = q('.sc-t-image')
      a.href = image; a.firstChild.src = image; a.hidden = false
    }
    // While aiming the read-out is a preview; buttons would only flicker past.
    if (!locked) return

    const box = q('.sc-t-actions')
    const rec = () => this.ajna.getObjectById?.(this._id) || null
    const button = (label, run, primary = false) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = primary ? 'sc-btn sc-btn-primary' : 'sc-btn'
      b.textContent = label
      b.addEventListener('click', async (ev) => {
        // The map would take the same tap as "beside the card".
        ev.stopPropagation()
        const r = rec()
        if (!r) return
        b.disabled = true
        try { await run(r, b) }
        catch (err) { console.warn('[scanner] action failed:', err?.message || err) }
        finally { b.disabled = false }
      })
      box.appendChild(b)
    }
    acts.forEach((a, i) => button(a.label, r => this.actions.trigger(r, a.key), i === 0))
    if (wiki) button(t('Artikel'), () => { window.open(wiki, '_blank', 'noopener') }, !acts.length)
    button(t('Details'), r => this.actions.trigger(r, 'examine'), !acts.length && !wiki)
    if (fold) button(fold === 'close' ? t('Zuklappen') : t('Aufklappen'), r => this.actions.toggleContainer(r))
    if (this.onShowOnMap) button(t('Auf Karte'), r => this.onShowOnMap(r))
    if (this.onScan) button(t('Im Scanner'), r => this.onScan(r))
    if (canPick) button(t('Einsammeln'), r => this.actions._pickup(r))
    if (owner && this.onEdit) button(t('Bearbeiten'), r => this.onEdit(r))
    if (this.onMore) button(t('Mehr …'), (r, b) => this.onMore(r, b))
    const release = document.createElement('button')
    release.type = 'button'
    release.className = 'sc-t-release'
    release.textContent = '✕'
    release.title = t('Lösen')
    release.setAttribute('aria-label', t('Lösen'))
    release.addEventListener('click', (ev) => { ev.stopPropagation(); this.onRelease?.() })
    q('.sc-t-head').appendChild(release)
  }

  _fill(rec, rel) {
    const e = this._el
    const person = String(rec.type || '').toLowerCase() === PRESENCE_TYPE
    setText(e.name, NearbyList.nameOf(rec))
    const kind = person ? anwesenheitsText(rec).sterne : kindLabel(rec)
    setText(e.sub, [kind, rel.locked ? t('erfasst') : t('loslassen zum Erfassen')].filter(Boolean).join(' · '))

    // Origin: who says so, and how old it is. The warning badge stays a badge.
    const info = provenanceInfo(this.filters, rec)
    const warning = renderProvenanceBadge(this.filters, rec, { onlyWarnings: true })
    const source = !warning && info ? this.filters.provenanceOf(rec).agentName || rec.state?.source || '' : ''
    const text = [source, ageText(rec.updated)].filter(Boolean).join(' · ')
    const sig = `${text}|${warning}|${rec._origin || ''}`
    if (sig !== this._originSig || !e.origin.firstChild) {
      this._originSig = sig
      e.origin.textContent = text
      e.origin.insertAdjacentHTML('beforeend', renderServerBadge(this.ajna, rec._origin) + warning)
    }

    const values = readingsFor(rec, rel)
    while (e.values.children.length > values.length) e.values.lastChild.remove()
    values.forEach((v, i) => {
      let cell = e.values.children[i]
      if (!cell) {
        cell = document.createElement('div')
        cell.innerHTML = '<small></small><strong></strong><em></em>'
        e.values.appendChild(cell)
      }
      const [label, value, unit] = cell.children
      setText(label, v.label); setText(value, v.value); setText(unit, v.unit)
    })

    const desc = person ? '' : describe(rec)
    setText(e.desc, desc)
    e.desc.hidden = !desc
  }
}

/** A quest says what to do and what it asks for; everything else describes itself. */
function describe(rec) {
  if (String(rec.type || '').toLowerCase() !== 'call') return String(inSprache(rec.description) || '').trim()
  const call = rec.state?.call || {}
  const requires = describeRequires(call)
  return [inSprache(call.task) || t('Auftrag ohne Beschreibung'),
    requires.length ? `${t('Gefordert')}: ${requires.join(', ')}` : ''].filter(Boolean).join(' · ')
}

function setText(el, text) { if (el.textContent !== text) el.textContent = text }
