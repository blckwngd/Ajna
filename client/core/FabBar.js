// FabBar — the launcher buttons (inventory, chat, friends, filter, quests,
// minimap) as ONE dock at the right edge of the screen.
//
// WHY THIS EXISTS. Five panels each grew their own floating button, each with
// its own CSS class, its own drag key and its own `setVisible`. Six buttons
// scattered over the screen were hard to hit and sat where you want to look
// in AR. Since 24.11.2026 they live in a vertical dock, centred at the right
// edge, that slides in and out:
//
//   • a HANDLE at the screen edge opens and closes it (also key H);
//   • a PIN keeps it open; unpinned, it closes after a tap on a button or
//     anywhere else on the screen;
//   • LONG PRESS on a button shows its label (the phone has no hover).
//
// WHY A WINDOW GLOBAL, not a module singleton: same reason as AccessoryHub.
// The views are separate webpack bundles, so a module-level instance would be
// bundled INTO each one and map.bundle.js would get a different dock than
// mobile.bundle.js on the same page. On a separate page a fresh dock is correct.
//
// A new launcher button therefore needs exactly one thing from this file —
// to register. It is moved into the dock and gets the size, the long-press
// label, the hotkey and the auto-close for free. Its own CSS (position,
// right, bottom) is overridden with !important below, so a panel keeps
// working on a page that never registered it (none exists today, but the
// rule costs nothing).

import { t } from './i18n.js'
import { icon } from './icons.js'

const KEY = '__ajnaFabBar'
const STORE_PINNED = 'ajna.fabs.pinned'

/** Marker on every registered button. */
export const FAB_CLASS = 'ajna-fab'
/** On <body> while the dock is closed (collapsed to the handle). */
export const OFF_CLASS = 'ajna-fabs-off'
/** Opens and closes the dock. „H" wie Hide. */
export const TOGGLE_KEY = 'h'
/** Long press this long shows a button's label instead of pressing it. */
export const LONG_PRESS_MS = 450
/** Order in the dock, top to bottom; unknown ids follow in registration order. */
const ORDER = ['inventory', 'log', 'friends', 'quests', 'filter', 'minimap']

/**
 * @typedef {object} FabEntry
 * @property {string} id        stable name, e.g. 'inventory'
 * @property {HTMLElement} el   the button
 * @property {string} label     German, for the title, the long-press tip and the key overview
 * @property {string} [hotkey]  single character, lower case
 * @property {() => void} [toggle]  what the key does; defaults to a click
 * @property {() => void} [close]   kept for callers; the dock no longer closes panels
 */

export function getFabBar() {
  const existing = typeof window !== 'undefined' ? window[KEY] : null
  if (existing) return existing
  const bar = new FabBar()
  if (typeof window !== 'undefined') window[KEY] = bar
  return bar
}

export class FabBar {
  constructor() {
    /** @type {Map<string, FabEntry>} */
    this.entries = new Map()
    this._dock = null
    this._items = null
    this._handle = null
    this._pin = null
    this._tip = null
    this._keyListener = null
    this._outsideListener = null
    this._pressTimer = null
    this._tipTimer = null
    this._suppressClick = false
    this._pinned = readFlag(STORE_PINNED, false)
    this._visible = this._pinned     // unpinned, the dock starts closed
    this._listeners = new Set()
    this._injectStyles()
  }

  // ── Anmeldung ──────────────────────────────────────────────────────────

  /**
   * Register a launcher button: it is moved into the dock. Returns the
   * unregister function.
   *
   * Registering twice under the same id replaces the entry — a view that
   * rebuilds its button (Minimap does, on dock/undock) must not leave a dead
   * element behind that a key press would still try to click.
   *
   * @param {FabEntry} entry
   * @returns {() => void}
   */
  register(entry) {
    if (!entry?.id || !entry?.el) return () => {}
    entry.el.classList.add(FAB_CLASS)
    entry.el.dataset.fab = entry.id
    if (entry.label && !entry.el.title) {
      entry.el.title = entry.hotkey ? `${entry.label} (${entry.hotkey.toUpperCase()})` : entry.label
    }
    this.entries.set(entry.id, entry)
    this._installKeys()
    this._ensureDock()
    if (this._items) {
      const i = ORDER.indexOf(entry.id)
      entry.el.style.order = String(i < 0 ? ORDER.length : i)
      this._items.appendChild(entry.el)
    }
    this._apply()
    this._emit()
    return () => {
      if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id)
      this._emit()
    }
  }

  /**
   * Build a plain launcher button and register it — for a dialog that has no
   * panel class of its own.
   *
   * @param {{id: string, label: string, icon: string, hotkey?: string,
   *          onClick: () => void, parent?: HTMLElement, posKey?: string}} opts
   * @returns {{ el: HTMLElement, dispose: () => void }}
   */
  createLauncher({ id, label, icon: symbol, hotkey, onClick, parent = null }) {
    const host = parent || document.body
    const el = document.createElement('button')
    el.type = 'button'
    el.className = `ajna-fab-launcher ajna-fab-${id}`
    el.title = hotkey ? `${label} (${hotkey.toUpperCase()})` : label
    el.setAttribute('aria-label', label)
    el.innerHTML = icon(symbol, 26)
    host.appendChild(el)   // register() moves it into the dock right away
    el.addEventListener('click', () => onClick())
    const unregister = this.register({ id, el, label, hotkey, toggle: onClick })

    return {
      el,
      dispose: () => {
        try { unregister() } catch {}
        el.remove()
      },
    }
  }

  // ── Auf- und Zuklappen ─────────────────────────────────────────────────

  isVisible() { return this._visible }

  /** Open (true) or close (false) the dock. Closing never closes a pinned dock. */
  setVisible(on) {
    const next = !!on || this._pinned
    if (next === this._visible) return
    this._visible = next
    this._apply()
    this._emit()
  }

  toggleVisible() { this.setVisible(!this._visible) }

  isPinned() { return this._pinned }

  /** Pinned, the dock stays open; unpinned, it closes after a tap. */
  setPinned(on) {
    this._pinned = !!on
    writeFlag(STORE_PINNED, this._pinned)
    if (this._pinned) this._visible = true
    this._apply()
    this._emit()
  }

  /** Für die Einstellungen: auf Änderungen hören. */
  onChange(fn) {
    this._listeners.add(fn)
    return () => this._listeners.delete(fn)
  }

  _emit() {
    for (const fn of this._listeners) { try { fn(this) } catch {} }
  }

  _apply() {
    const body = document.body
    if (!body) return
    body.classList.toggle(OFF_CLASS, !this._visible)
    if (this._dock) {
      this._dock.dataset.state = this._visible ? (this._pinned ? 'pinned' : 'open') : 'closed'
      this._dock.classList.toggle('open', this._visible)
    }
    if (this._handle) {
      this._handle.title = (this._visible ? t('Leiste schließen') : t('Leiste öffnen'))
        + ` (${TOGGLE_KEY.toUpperCase()})`
      this._handle.setAttribute('aria-expanded', String(this._visible))
    }
    if (this._pin) {
      this._pin.classList.toggle('active', this._pinned)
      this._pin.title = this._pinned ? t('Leiste lösen — schließt nach dem Antippen wieder') : t('Leiste anheften — bleibt offen')
      this._pin.setAttribute('aria-pressed', String(this._pinned))
    }
  }

  // ── Die Leiste ─────────────────────────────────────────────────────────

  _ensureDock() {
    if (this._dock?.isConnected) return
    if (typeof document === 'undefined' || !document.body) return
    const dock = document.createElement('div')
    dock.className = 'ajna-fab-dock'
    dock.innerHTML = `
      <button type="button" class="ajna-fab-handle"><span class="ajna-fab-chevron" aria-hidden="true">‹</span></button>
      <div class="ajna-fab-dock-bar">
        <button type="button" class="ajna-fab-pin">${icon('pin', 18)}</button>
        <div class="ajna-fab-dock-items"></div>
      </div>
      <div class="ajna-fab-tip" role="tooltip" hidden></div>`
    document.body.appendChild(dock)
    this._dock = dock
    this._items = dock.querySelector('.ajna-fab-dock-items')
    this._handle = dock.querySelector('.ajna-fab-handle')
    this._pin = dock.querySelector('.ajna-fab-pin')
    this._tip = dock.querySelector('.ajna-fab-tip')
    this._handle.setAttribute('aria-label', t('Leiste öffnen oder schließen'))
    this._pin.setAttribute('aria-label', t('Leiste anheften'))
    this._handle.addEventListener('click', () => this.toggleVisible())
    this._pin.addEventListener('click', () => this.setPinned(!this._pinned))

    // LONG PRESS = label, not action. The timer starts on pointerdown; if it
    // fires, the following click is swallowed (capture phase, before the
    // button's own listener). Any release or leave before that cancels it.
    this._items.addEventListener('pointerdown', (ev) => {
      const btn = ev.target.closest(`.${FAB_CLASS}`)
      if (!btn) return
      this._clearPress()
      this._pressTimer = setTimeout(() => {
        this._pressTimer = null
        this._suppressClick = true
        this._showTip(btn)
        // If the release never produces a click (Android cancels the pointer
        // on a long press), the flag must not swallow the next real tap.
        setTimeout(() => { this._suppressClick = false }, 700)
      }, LONG_PRESS_MS)
    })
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      this._items.addEventListener(type, () => this._clearPress())
    }
    this._items.addEventListener('click', (ev) => {
      if (this._suppressClick) {
        this._suppressClick = false
        ev.stopPropagation(); ev.preventDefault()
        return
      }
      // A tap on a button closes the dock — unless it is pinned.
      if (ev.target.closest(`.${FAB_CLASS}`) && !this._pinned) this.setVisible(false)
    }, true)
    // No context menu on long press (Android shows one for any held element).
    dock.addEventListener('contextmenu', (ev) => ev.preventDefault())

    // A tap anywhere else closes the dock — unless pinned.
    this._outsideListener = (ev) => {
      if (!this._visible || this._pinned) return
      if (this._dock.contains(ev.target)) return
      this.setVisible(false)
    }
    document.addEventListener('pointerdown', this._outsideListener, true)
  }

  _clearPress() {
    if (this._pressTimer) { clearTimeout(this._pressTimer); this._pressTimer = null }
  }

  _showTip(btn) {
    const entry = this.entries.get(btn.dataset.fab)
    const tip = this._tip
    if (!tip) return
    tip.textContent = entry?.label || btn.getAttribute('aria-label') || btn.title || ''
    if (!tip.textContent) return
    const r = btn.getBoundingClientRect(), d = this._dock.getBoundingClientRect()
    tip.style.top = `${r.top + r.height / 2 - d.top}px`
    tip.hidden = false
    if (this._tipTimer) clearTimeout(this._tipTimer)
    this._tipTimer = setTimeout(() => { tip.hidden = true; this._tipTimer = null }, 1600)
  }

  // ── Tasten ─────────────────────────────────────────────────────────────

  /** Was welche Taste tut — für eine Übersicht in den Einstellungen. */
  hotkeys() {
    const list = [...this.entries.values()]
      .filter(e => e.hotkey)
      .map(e => ({ key: e.hotkey.toUpperCase(), label: e.label }))
    list.sort((a, b) => a.key.localeCompare(b.key))
    return [...list, { key: TOGGLE_KEY.toUpperCase(), label: t('Leiste öffnen oder schließen') }]
  }

  _installKeys() {
    if (this._keyListener || typeof document === 'undefined') return
    this._keyListener = (ev) => {
      if (!shouldHandleKey(ev)) return
      const key = String(ev.key || '').toLowerCase()
      if (key === TOGGLE_KEY) {
        ev.preventDefault()
        this.toggleVisible()
        return
      }
      // The keys work with the dock closed, too: it only saves space, and
      // whoever presses I wants the inventory, not the dock.
      for (const e of this.entries.values()) {
        if (e.hotkey && e.hotkey.toLowerCase() === key) {
          ev.preventDefault()
          try { (e.toggle || (() => e.el.click()))() } catch (err) {
            console.warn('[fabbar]', e.id, err?.message || err)
          }
          return
        }
      }
    }
    document.addEventListener('keydown', this._keyListener)
  }

  dispose() {
    if (this._keyListener) document.removeEventListener('keydown', this._keyListener)
    this._keyListener = null
    if (this._outsideListener) document.removeEventListener('pointerdown', this._outsideListener, true)
    this._outsideListener = null
    this._clearPress()
    if (this._tipTimer) clearTimeout(this._tipTimer)
    this._dock?.remove()
    this._dock = this._items = this._handle = this._pin = this._tip = null
    this.entries.clear()
    document.body?.classList.remove(OFF_CLASS)
    if (typeof window !== 'undefined' && window[KEY] === this) delete window[KEY]
  }

  _injectStyles() {
    if (typeof document === 'undefined') return
    if (document.getElementById('ajna-fabbar-styles')) return
    const style = document.createElement('style')
    style.id = 'ajna-fabbar-styles'
    style.textContent = `
      /* The dock: right edge, vertically centred. Closed, it slides off the
         screen by its own width; the handle hangs on its left edge and so
         stays visible. 160 ms: noticeable, not slow. */
      .ajna-fab-dock {
        position: fixed; right: 0; top: 50%; z-index: 1100; /* above the views, below every dialog */
        transform: translate(100%, -50%);
        transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
        -webkit-touch-callout: none; user-select: none;
      }
      .ajna-fab-dock.open { transform: translate(0, -50%); }
      .ajna-fab-dock-bar {
        display: flex; flex-direction: column; align-items: center; gap: 10px;
        padding: 10px 8px; border-radius: 16px 0 0 16px;
        border: 1px solid var(--ui-line); border-right: none;
        background: var(--ui-panel); box-shadow: 0 4px 18px var(--ui-shadow);
        max-height: calc(100vh - 140px); overflow-y: auto; overflow-x: hidden;
      }
      .ajna-fab-dock-items { display: flex; flex-direction: column; gap: 10px; }

      /* Every registered button, whatever its own CSS says: in the flow of
         the dock, one size. relative, not static — the badges hang on it. */
      .ajna-fab-dock .${FAB_CLASS} {
        position: relative !important; left: auto !important; top: auto !important;
        right: auto !important; bottom: auto !important; margin: 0 !important;
        width: 56px !important; height: 56px !important; border-radius: 50% !important;
        font-size: 27px !important; line-height: 1 !important;
        display: flex !important; align-items: center; justify-content: center;
        z-index: auto !important; box-shadow: none !important; transform: none;
        touch-action: manipulation; -webkit-tap-highlight-color: transparent;
        cursor: pointer;
      }
      .ajna-fab-dock .${FAB_CLASS}[style*="display: none"] { display: none !important; }
      /* Buttons built by createLauncher have no panel CSS of their own. */
      .ajna-fab-launcher {
        padding: 0; border: 1px solid var(--ui-line);
        background: var(--ui-raised); color: var(--ui-ink);
      }
      .ajna-fab-launcher:hover { background: var(--ui-hover); }
      .ajna-fab-dock .${FAB_CLASS}:active { transform: scale(0.94); }

      .ajna-fab-pin {
        width: 34px; height: 34px; border-radius: 50%; padding: 0;
        border: 1px solid var(--ui-line); background: var(--ui-tint);
        color: var(--ui-ink); font-size: 16px; line-height: 1; cursor: pointer; opacity: 0.7;
        display: flex; align-items: center; justify-content: center;
        -webkit-tap-highlight-color: transparent;
      }
      .ajna-fab-pin.active { opacity: 1; background: color-mix(in srgb, var(--ui-warn) 25%, transparent); border-color: var(--ui-accent); }

      /* The handle: a tab on the dock's left edge, big enough for a thumb. */
      .ajna-fab-handle {
        position: absolute; right: 100%; top: 50%; transform: translateY(-50%);
        width: 30px; height: 72px; padding: 0;
        border: 1px solid var(--ui-line); border-right: none;
        border-radius: 12px 0 0 12px;
        background: var(--ui-panel); color: var(--ui-ink); cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        box-shadow: -2px 0 10px var(--ui-shadow);
        -webkit-tap-highlight-color: transparent;
      }
      .ajna-fab-handle:hover { background: var(--ui-raised); }
      .ajna-fab-chevron {
        font-size: 28px; line-height: 1; opacity: 0.9;
        transition: transform 160ms ease;
      }
      .ajna-fab-dock.open .ajna-fab-chevron { transform: rotate(180deg); }

      /* Long-press label, left of the dock, at the button's height. */
      .ajna-fab-tip {
        position: absolute; right: calc(100% + 38px); transform: translateY(-50%);
        padding: 6px 10px; border-radius: 8px; white-space: nowrap;
        background: var(--ui-panel); color: var(--ui-ink); font-size: 14px;
        border: 1px solid var(--ui-line); box-shadow: 0 2px 10px var(--ui-shadow);
        pointer-events: none;
      }
      .ajna-fab-tip[hidden] { display: none; }
    `
    document.head.appendChild(style)
  }
}

/**
 * Darf diese Taste als Kürzel gelten?
 *
 * Nein, sobald jemand tippt oder eine Sondertaste hält — „f" in einem
 * Suchfeld darf keinen Dialog öffnen, und Strg-F gehört dem Browser.
 * Exportiert, weil genau diese Regel die ist, die man testen will.
 */
export function shouldHandleKey(ev) {
  if (!ev || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return false
  if (ev.isComposing || ev.repeat) return false
  const el = ev.target
  // KEIN ZUGRIFF AUF `document` HIER. Die Prüfung braucht ihn nicht — `document`
  // und `<body>` fallen ohnehin durch die Tag-Liste unten — und mit ihm wäre
  // diese Regel nur im Browser prüfbar. Ein Test hat genau das aufgedeckt.
  if (!el) return true
  const tag = String(el.tagName || '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return false
  if (el.isContentEditable) return false
  // Ein Element mit eigener Tastenbedienung (Schieberegler, Liste) behält sie.
  if (typeof el.closest === 'function' && el.closest('[data-keys="own"]')) return false
  return true
}

function readFlag(key, fallback) {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch { return fallback }
}

function writeFlag(key, on) {
  try { localStorage.setItem(key, on ? '1' : '0') } catch {}
}
