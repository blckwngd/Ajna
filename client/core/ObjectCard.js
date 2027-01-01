// ObjectCard — "Details" and "Untersuchen" in every view: one object as a
// playing card with picture, values, text and what can be done with it.
//
// Map, AR and shell are separate bundles; the card in the DOM is the only
// shared state, so opening one replaces whatever card is there.

import { t } from './i18n.js'
import { icon } from './icons.js'
import { emojiOf, iconOf, modelPictureOf } from './Appearance.js'
import { scanMode } from './scanModes.js'
import { PRESENCE_TYPE, anwesenheitsText } from './PresenceService.js'
import { NearbyList, kindLabel } from './NearbyList.js'
import { provenanceInfo, renderProvenanceBadge } from './Provenance.js'
import { renderServerBadge } from './ServerBadge.js'
import { wikiLinkOf } from './wikiLinks.js'
import { ageText, bearingDeg } from './scanReadings.js'
import { factsOf, imageOf, lifeOf, photoCreditOf, storyOf } from './objectFacts.js'
import { isCollectAction } from './InteractionReply.js'
import { isContainer, isExpanded } from './containers.js'
import { abstandM } from './aktionsReichweite.js'
import { UI_CSS } from './uiStyles.js'

const ID = 'ajnaObjectCard'
const MAX_ACTIONS = 3
// Placeholder where neither picture, model nor emoji says what it is.
const PLACEHOLDERS = { item: 'box', default: 'box', aircraft: 'plane', ship: 'ship', car: 'car', player: 'account' }
const glyphOf = (record, mode) => {
  const placeholder = PLACEHOLDERS[String(record.type || '').toLowerCase()]
  return (emojiOf(record) || !placeholder) && iconOf(record, '') || icon(placeholder || mode.icon, 104)
}
const isExamine = (key) => /^(examine|untersuchen|read|lesen)$/i.test(String(key || ''))

export function closeObjectCard() { document.getElementById(ID)?._close?.() }

/**
 * @param {object} record
 * @param {{ajna:object, filters?:object|null, actions?:object|null,
 *          position?:{lat:number, lon:number}|null}} ctx   without `actions` the card only informs
 */
export function openObjectCard(record, { ajna, filters = null, actions = null, position = null }) {
  closeObjectCard()
  injectStyles()
  const person = String(record.type || '').toLowerCase() === PRESENCE_TYPE
  const mode = scanMode(filters?.modeOf?.(record))
  const wrap = document.createElement('div')
  wrap.id = ID
  wrap.className = 'oc-wrap'
  wrap.style.setProperty('--ui-accent', `var(--ui-${mode.key})`)
  wrap.innerHTML = `
    <div class="oc-card" role="dialog" aria-modal="true" aria-labelledby="ocName">
      <div class="oc-head"><h2 id="ocName"></h2><button type="button" class="oc-close" aria-label="${t('Schließen')}">✕</button></div>
      <div class="oc-art"><span class="oc-glyph" aria-hidden="true">${glyphOf(record, mode)}</span></div>
      <div class="oc-kind">${icon(mode.icon, 18)}<span></span></div>
      <div class="oc-body">
        <div class="oc-life" hidden><span>${t('Leben')}</span><div><i></i></div><strong></strong></div>
        <p class="oc-story"></p>
        <dl class="oc-facts"></dl>
        <div class="oc-origin"></div>
      </div>
      <div class="oc-actions"></div>
    </div>`
  const q = (s) => wrap.querySelector(s)
  q('h2').textContent = NearbyList.nameOf(record)
  q('.oc-kind span').textContent = person ? anwesenheitsText(record).sterne : kindLabel(record)

  const photo = imageOf(record), model = photo ? null : modelPictureOf(record)
  if (photo || model) {
    const img = new Image()
    img.alt = ''
    img.referrerPolicy = 'no-referrer'
    // Until then, and on failure, the symbol stays.
    img.onload = () => {
      const art = q('.oc-art')
      art.replaceChildren(img)
      art.classList.toggle('oc-model', !!model)
      const credit = photo && photoCreditOf(record)
      if (credit) {
        const a = document.createElement('a')
        a.className = 'oc-credit'
        a.href = credit.link; a.target = '_blank'; a.rel = 'noopener noreferrer'
        a.textContent = `${t('Foto')}: ${[credit.by, new URL(credit.link).hostname].filter(Boolean).join(' · ')}`
        art.append(a)
      }
      if (!model?.tint) return
      const tint = document.createElement('i')
      tint.style.backgroundColor = model.tint
      tint.style.webkitMaskImage = tint.style.maskImage = `url("${model.src}")`
      art.append(tint)
    }
    img.src = photo || model.src
  }

  const life = lifeOf(record)
  if (life) {
    q('.oc-life').hidden = false
    q('.oc-life i').style.width = `${life.current / life.max * 100}%`
    q('.oc-life strong').textContent = `${life.current} / ${life.max}`
  }
  const known = position && Number.isFinite(position.lat) && Number.isFinite(record.lat) && !record.carried_by
  const rel = known ? { distanceM: abstandM(position.lat, position.lon, record.lat, record.lon), bearing: bearingDeg(position, record) } : {}
  const facts = factsOf(record, rel)
  q('.oc-story').textContent = person ? '' : storyOf(record, facts.length > 0 || !!life)
  q('.oc-facts').append(...facts.map(({ label, value }) => {
    const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = label; dd.textContent = value
    row.append(dt, dd)
    return row
  }))

  const warning = renderProvenanceBadge(filters, record, { onlyWarnings: true })
  const source = !warning && provenanceInfo(filters, record) ? filters.provenanceOf(record).agentName || record.state?.source : ''
  q('.oc-origin').textContent = [source, ageText(record.updated)].filter(Boolean).join(' · ')
  q('.oc-origin').insertAdjacentHTML('beforeend', renderServerBadge(ajna, record._origin) + warning)

  const before = document.activeElement
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); wrap._close() } }
  wrap._close = () => {
    document.removeEventListener('keydown', onKey, true)
    wrap.remove()
    before?.focus?.({ preventScroll: true })
  }
  const button = (label, run) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = q('.oc-actions').childElementCount ? 'sc-btn' : 'sc-btn sc-btn-primary'
    b.textContent = label
    b.addEventListener('click', () => { wrap._close(); run() })
    q('.oc-actions').append(b)
  }
  if (actions && !record.carried_by) {
    const collectible = actions.canCollect(record)
    if (isContainer(record)) button(isExpanded(record) ? t('Zuklappen') : t('Aufklappen'), () => actions.toggleContainer(record))
    const own = actions.actionsFor(record).filter(a => !isExamine(a.key) && !(collectible && isCollectAction(a.key)))
    for (const a of own.slice(0, MAX_ACTIONS)) button(a.label, () => actions.trigger(record, a.key))
    if (collectible) button(t('Einsammeln'), () => actions.collect(record))
  }
  const wiki = wikiLinkOf(record)
  if (wiki) button(t('Artikel'), () => window.open(wiki, '_blank', 'noopener'))

  // The right to edit may have to come from the server first.
  if (actions?.edit && !person) actions.rightsOn(record).then(r => { if (r.canEdit) button(t('Bearbeiten'), () => actions.edit(record)) }).catch(() => {})

  // Only a press that starts beside the card closes it, not a drag out of it.
  let outside = false
  wrap.addEventListener('pointerdown', (ev) => { outside = ev.target === wrap })
  wrap.addEventListener('click', (ev) => { ev.stopPropagation(); if (outside && ev.target === wrap) wrap._close() })
  q('.oc-close').addEventListener('click', () => wrap._close())
  document.addEventListener('keydown', onKey, true)
  document.body.appendChild(wrap)
  q('.oc-close').focus({ preventScroll: true })
}

function injectStyles() {
  if (document.getElementById('ajnaObjectCardStyles')) return
  const s = document.createElement('style')
  s.id = 'ajnaObjectCardStyles'
  s.textContent = (document.querySelector('.shell-tabbar') ? '' : UI_CSS) + `
.oc-wrap { position: fixed; inset: 0; z-index: 5900; display: grid; place-items: center; background: var(--ui-scrim); font: 15px/1.45 var(--ui-font);
  padding: calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 12px) 12px calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 12px); }
.oc-card { box-sizing: border-box; width: min(350px, 100%); max-height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; color: var(--ui-ink);
  background: linear-gradient(var(--ui-accent) 0 0) top / 100% 36px no-repeat var(--ui-panel); border: 7px solid var(--ui-accent); border-radius: 26px; box-shadow: 0 18px 60px var(--ui-shadow); animation: oc-in 180ms ease-out; }
@keyframes oc-in { from { opacity: 0; transform: translateY(18px) rotate(-1.5deg) scale(.96); } }
.oc-head { display: flex; align-items: center; gap: 6px; padding: 2px 2px 7px 12px; background: var(--ui-accent); color: var(--ui-on); }
.oc-head h2 { flex: 1; min-width: 0; margin: 0; font: 600 23px/1.12 var(--ui-cond); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.oc-close { flex: none; width: 40px; height: 40px; border: 0; border-radius: 20px; background: none; color: inherit; font-size: 18px; cursor: pointer; }
.oc-close:focus-visible { outline: 2px solid currentColor; outline-offset: -4px; }
.oc-art { flex: 0 1 205px; min-height: 90px; display: grid; place-items: center; overflow: hidden; border-radius: 16px 16px 0 0;
  background: repeating-radial-gradient(circle at 50% 50%, transparent 0 25px, color-mix(in srgb, var(--ui-accent) 28%, transparent) 25px 26px), radial-gradient(circle, color-mix(in srgb, var(--ui-accent) 34%, var(--ui-panel)), var(--ui-bg) 78%); }
.oc-art img { width: 100%; height: 100%; object-fit: cover; display: block; min-height: 0; }
.oc-art { position: relative; }
.oc-credit { position: absolute; right: 0; bottom: 0; max-width: 100%; box-sizing: border-box; padding: 5px 10px; border-radius: 10px 0 0 0; background: var(--ui-panel); color: var(--ui-ink); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oc-art.oc-model { position: relative; isolation: isolate; }
.oc-art.oc-model img, .oc-art.oc-model i { position: absolute; inset: 10px; width: calc(100% - 20px); height: calc(100% - 20px); }
.oc-art.oc-model img { object-fit: contain; }
.oc-art.oc-model i { mix-blend-mode: multiply; -webkit-mask: center / contain no-repeat; mask: center / contain no-repeat; }
.oc-glyph { font-size: 92px; line-height: 1; color: var(--ui-accent); filter: drop-shadow(0 6px 10px var(--ui-shadow)); }
.oc-kind { flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 14px; background: var(--ui-raised); border-block: 1px solid var(--ui-line); font: 500 16px var(--ui-cond); }
.oc-kind svg { color: var(--ui-accent); }
.oc-body { flex: 1 1 auto; min-height: 60px; overflow-y: auto; padding: 11px 14px 10px; }
.oc-life { display: flex; align-items: center; gap: 10px; margin-bottom: 9px; }
.oc-life[hidden] { display: none; }
.oc-life div { flex: 1; height: 9px; border-radius: 5px; background: var(--ui-raised); overflow: hidden; }
.oc-life i { display: block; height: 100%; background: var(--ui-bad); }
.oc-life strong { font: 500 18px var(--ui-cond); }
.oc-story { margin: 0 0 10px; white-space: pre-line; overflow-wrap: anywhere; }
.oc-story:empty, .oc-facts:empty, .oc-actions:empty { display: none; }
.oc-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; margin: 0 0 9px; border: 1px solid var(--ui-line); border-radius: 12px; overflow: hidden; background: var(--ui-line); }
.oc-facts div { min-width: 0; padding: 6px 10px; background: var(--ui-panel); }
.oc-facts div:last-child:nth-child(odd) { grid-column: 1 / -1; }
.oc-facts dt { color: var(--ui-dim); font-size: 13px; }
.oc-facts dd { margin: 0; font: 500 18px/1.2 var(--ui-cond); overflow-wrap: anywhere; }
.oc-origin { color: var(--ui-dim); font-size: 13px; }
.oc-actions { flex: none; display: flex; flex-wrap: wrap; gap: 7px; padding: 9px 12px 11px; border-top: 1px solid var(--ui-line); }
@media (max-height: 460px) and (min-width: 600px) {
  .oc-card { display: grid; width: min(640px, 100%); grid-template-columns: 230px 1fr; grid-template-rows: auto auto minmax(0, 1fr) auto; }
  .oc-head { grid-column: 1 / -1; }
  .oc-art { grid-row: 2 / -1; border-radius: 0; }
  .oc-kind, .oc-body, .oc-actions { grid-column: 2; }
}
@media (prefers-reduced-motion: reduce) { .oc-card { animation: none; } }`
  document.head.appendChild(s)
}
