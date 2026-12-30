import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
const { THEMES, themeChoice, resolveTheme, themeCss } = await import('./theme.js')
const { SCAN_MODES } = await import('./scanModes.js')

test('auto follows the device, an unknown choice is dark', () => {
  assert.equal(resolveTheme('auto', true), 'light')
  assert.equal(resolveTheme('auto', false), 'dark')
  assert.equal(resolveTheme('light', false), 'light')
  assert.equal(resolveTheme('nonsense', true), 'dark')
})

test('the old choice of the scanner is taken over, a new one wins', () => {
  assert.equal(themeChoice(), 'dark')
  store.set('ajna.scanner.theme', '"light"')
  assert.equal(themeChoice(), 'light')
  store.set('ajna.theme', 'auto')
  assert.equal(themeChoice(), 'auto')
})

test('all themes define the same variables', () => {
  const keys = (o) => Object.keys(o).sort()
  for (const th of Object.values(THEMES)) {
    assert.deepEqual(keys(th.vars), keys(THEMES.dark.vars))
    assert.deepEqual(keys(th.map), keys(THEMES.dark.map))
  }
})

test('every variable the client uses exists', () => {
  const css = themeCss() + readFileSync(new URL('./uiStyles.js', import.meta.url), 'utf8')
  const known = new Set([...css.matchAll(/--ui-([a-z-]+):/g)].map(m => m[1]))
  for (const f of ['QuestPanel', 'QuestEditor', 'GroupDialog', 'ServerDialog', 'PermissionDialog', 'MessageLogPanel', 'ProfileDialog',
    'FilterDialog', 'InventoryUI', 'ServerProfile', 'FriendsDialog', 'ContextMenu', 'Toast', 'FabBar', 'uiStyles', 'scannerStyles', 'EditorUI', 'Minimap']) {
    const src = readFileSync(new URL(`./${f}.js`, import.meta.url), 'utf8')
    for (const [, name] of src.matchAll(/var\(--ui-([a-z-]+)/g)) assert.ok(known.has(name), `${f}: --ui-${name}`)
  }
})

/** WCAG contrast of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test('text is readable in every theme', () => {
  for (const [name, { base, vars: v }] of Object.entries(THEMES)) {
    for (const bg of [v.bg, v.panel, v.raised, v.field]) {
      for (const k of ['ink', 'dim', 'good', 'warn', 'bad']) assert.ok(contrast(v[k], bg) >= 4.5, `${name}: ${k} on ${bg} = ${contrast(v[k], bg).toFixed(2)}`)
    }
    assert.ok(contrast(v['on-danger'], v.danger) >= 4.5, `${name}: on-danger`)
    for (const m of SCAN_MODES) assert.ok(contrast(v.on, m[base]) >= 4.5, `${name}: text on ${m.key} = ${contrast(v.on, m[base]).toFixed(2)}`)
  }
})
