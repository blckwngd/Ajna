// theme — one place that says which colours the app wears.
//
// Every stylesheet uses the variables below (`--ui-…`) and never a colour of
// its own. A new theme is therefore one more table in THEMES, nothing else.
//
// The choice ("auto" follows the device) lives in localStorage; the RESULT
// ("dark"/"light") stands on <html data-theme>. The page is made of several
// bundles, each with its own copy of this module — the attribute and the
// event are what they share.

import { SCAN_MODES } from './scanModes.js'
import { UI_CSS } from './uiStyles.js'

const KEY = 'ajna.theme'
/** Before 30.12.2026 only the scanner had a theme. */
const KEY_SCANNER = 'ajna.scanner.theme'
export const THEME_EVENT = 'ajna:theme'
export const CHOICES = ['dark', 'light', 'auto']

/**
 * `base` tells the few places that need a yes/no (map contrast, mode colours)
 * whether the theme is dark or light.
 */
export const THEMES = {
  dark: {
    base: 'dark',
    vars: {
      bg: '#0b0f14', panel: '#131a22', raised: '#1e2935', hover: '#283645', field: '#080c10',
      ink: '#e6ebf0', dim: '#94a3b3', line: '#26313d', on: '#0b0f14',
      good: '#7cc4a0', warn: '#e9a94b', bad: '#ee9384', danger: '#8f3a30', 'on-danger': '#ffffff',
      scrim: 'rgba(3,6,9,.62)', shadow: 'rgba(0,0,0,.5)',
    },
    map: { ground: '#0d131a', water: '#12283a', park: '#101d1a', building: '#17212b', outline: '#2b3947',
      minor: '#33424f', main: '#566a7b', text: '#94a3b3' },
  },
  light: {
    base: 'light',
    vars: {
      bg: '#eef1f3', panel: '#ffffff', raised: '#e2e8ec', hover: '#d3dbe1', field: '#ffffff',
      ink: '#17212b', dim: '#52606d', line: '#c5cdd5', on: '#ffffff',
      good: '#196b49', warn: '#805000', bad: '#a03c2b', danger: '#a8412f', 'on-danger': '#ffffff',
      scrim: 'rgba(23,33,43,.45)', shadow: 'rgba(23,33,43,.28)',
    },
    map: { ground: '#f8fafb', water: '#d3e3ec', park: '#e6efe6', building: '#dde3e8', outline: '#c3ccd4',
      minor: '#a9b4bf', main: '#7d8a97', text: '#52606d' },
  },
}

const read = (key) => { try { return localStorage.getItem(key) } catch { return null } }

/** What the player chose: 'dark' | 'light' | 'auto'. */
export function themeChoice() {
  const v = read(KEY)
  if (CHOICES.includes(v)) return v
  let old = null
  try { old = JSON.parse(read(KEY_SCANNER)) } catch {}
  return old === 'light' ? 'light' : 'dark'
}

export function resolveTheme(choice, prefersLight) {
  if (choice === 'auto') return prefersLight ? 'light' : 'dark'
  return THEMES[choice] ? choice : 'dark'
}

const lightQuery = () => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)')) || null

/** The theme that is on right now. */
export function currentTheme() {
  const set = typeof document !== 'undefined' ? document.documentElement?.dataset?.theme : null
  return THEMES[set] ? set : resolveTheme(themeChoice(), !!lightQuery()?.matches)
}
export const themeBase = () => THEMES[currentTheme()].base
export const mapColors = () => THEMES[currentTheme()].map

/** Colour of a mode in the current theme. */
export const modeColor = (mode) => mode[themeBase()]

export function setThemeChoice(choice) {
  if (!CHOICES.includes(choice)) return
  try { localStorage.setItem(KEY, choice) } catch {}
  apply()
}

/** @param {(theme:string)=>void} fn  @returns {() => void} */
export function onThemeChange(fn) {
  const h = (ev) => fn(ev.detail)
  window.addEventListener(THEME_EVENT, h)
  return () => window.removeEventListener(THEME_EVENT, h)
}

/** The CSS variables of all themes. */
export function themeCss() {
  return Object.entries(THEMES).map(([name, th]) => {
    const vars = { ...th.vars, ...Object.fromEntries(SCAN_MODES.map(m => [m.key, m[th.base]])) }
    const body = Object.entries(vars).map(([k, v]) => `--ui-${k}: ${v};`).join(' ')
    const root = name === 'dark' ? ':root, ' : ''
    return `${root}:root[data-theme="${name}"] { color-scheme: ${th.base}; ${body} --ui-accent: var(--ui-all); }`
  }).join('\n')
}

function apply() {
  const next = resolveTheme(themeChoice(), !!lightQuery()?.matches)
  const root = document.documentElement
  if (root.dataset.theme === next) return
  root.dataset.theme = next
  let meta = document.querySelector('meta[name="theme-color"]')
  if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta) }
  meta.content = THEMES[next].vars.bg
  window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: next }))
}

/** Call once per bundle, before anything draws. Harmless when repeated. */
export function initTheme() {
  if (typeof document === 'undefined') return
  if (!document.getElementById('ajna-theme')) {
    const s = document.createElement('style')
    s.id = 'ajna-theme'
    s.textContent = themeCss() + UI_CSS
    document.head.prepend(s)
    lightQuery()?.addEventListener?.('change', apply)
  }
  apply()
}
