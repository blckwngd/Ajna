// uiStyles — the shared look: title bar, sheets, buttons, cards, switches.
// Colours come from theme.js as `--ui-…`; a component sets `--ui-accent` when
// it belongs to a theme of its own (quests violet, chat red …).
//
// Some selectors repeat a class (`.ui-head.ui-head`) on purpose: the dialogs
// style their bare <button> elements, and the shared header has to win.

export const UI_CSS = `
:root {
  --ui-font: ui-sans-serif, system-ui, -apple-system, sans-serif;
  --ui-cond: "Bahnschrift Condensed", "Roboto Condensed", sans-serif-condensed, system-ui, sans-serif;
  --ui-tint: color-mix(in srgb, var(--ui-ink) 5%, transparent);
}
.ui-icon { display: block; flex: none; }

/* ── Title bar of the views (map, AR, settings) ─────────────────────── */
.ui-bar { display: flex; gap: 4px; height: 40px; font: 500 15px var(--ui-cond); color: var(--ui-ink); }
.ui-bar-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; margin: 0; padding: 0 12px 0 22px;
  background: var(--ui-accent); color: var(--ui-on); border: 0; border-radius: 22px 0 0 4px; font: 600 19px var(--ui-cond);
  letter-spacing: .06em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-align: left; }
.ui-seg { display: flex; align-items: center; justify-content: center; gap: 6px; min-width: 46px; padding: 0 12px;
  background: var(--ui-panel); border: 1px solid var(--ui-line); color: var(--ui-ink); font: inherit; white-space: nowrap; }
button.ui-seg { cursor: pointer; }
.ui-seg[hidden] { display: none; }
.ui-bar > :last-child { border-radius: 0 20px 20px 0; }

/* ── Header of a dialog: h3 becomes the coloured bar ────────────────── */
.ui-head.ui-head.ui-head { display: flex; align-items: stretch; justify-content: flex-start; gap: 4px; min-height: 40px;
  margin: 0 0 8px; padding: 0; border: 0; background: none; font: 500 15px var(--ui-cond); }
.ui-head.ui-head.ui-head > h3 { flex: 1; min-width: 0; display: flex; align-items: center; margin: 0; padding: 0 12px 0 20px;
  background: var(--ui-accent); color: var(--ui-on); border-radius: 20px 0 0 4px; font: 600 18px var(--ui-cond);
  letter-spacing: .05em; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-head.ui-head.ui-head > button { min-width: 46px; min-height: 40px; padding: 0 12px; border-radius: 0; cursor: pointer;
  background: var(--ui-panel); border: 1px solid var(--ui-line); color: var(--ui-ink); font: 500 17px var(--ui-cond); line-height: 1; }
.ui-head.ui-head.ui-head > button:hover { background: var(--ui-raised); color: var(--ui-ink); }
.ui-head.ui-head.ui-head > button[hidden] { display: none; }
.ui-head.ui-head.ui-head > :last-child { border-radius: 0 18px 18px 0; }

.ui-sheet > .ui-head { position: sticky; top: 0; z-index: 4; background: var(--ui-bg); box-shadow: 0 -10px 0 var(--ui-bg); flex: none; }
.ajna-msglog > .ui-head { background: none; box-shadow: none; }

@media (max-width: 400px) { .ui-frame .ui-seg-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }
/* Low screens: the handle stays above the card of the selected object */
@media (max-height: 760px) and (min-height: 461px) { .ajna-fab-dock:not(.open) { top: 35%; } }

/* The handle of the dock covers no switches in the settings */
body:has(.shell-tabbar button[data-tab="settings"].active) .ajna-fab-dock { display: none; }

/* ── Dialog as a sheet: from below on the phone, a window on the desktop ── */
.ui-sheet.ui-sheet { box-sizing: border-box; background: var(--ui-bg); color: var(--ui-ink); border: 1px solid var(--ui-line);
  border-radius: 24px; padding: 10px; font-family: var(--ui-font); font-size: 15px; min-width: 0; }
@media (max-width: 640px) {
  .ui-sheet.ui-sheet { align-self: flex-end; width: 100%; max-width: none; margin: 0; border-radius: 24px 24px 0 0;
    border-left: 0; border-right: 0; border-bottom: 0;
    padding-bottom: calc(10px + var(--safe-bottom, env(safe-area-inset-bottom, 0px))); }
}
.ui-sheet button:focus-visible, .ui-frame button:focus-visible, .settings-view button:focus-visible {
  outline: 2px solid var(--ui-ink); outline-offset: 2px; }

/* Tabs of a dialog */
.ui-tabs.ui-tabs { display: flex; gap: 4px; margin: 0 0 8px; }
.ui-tabs[hidden].ui-tabs { display: none; }
.ui-tabs.ui-tabs button { flex: 1; min-width: 0; min-height: 40px; padding: 0 6px; border: 0; border-radius: 0; background: var(--ui-panel); color: var(--ui-ink);
  font: 500 15.5px var(--ui-cond); cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; }
.ui-tabs.ui-tabs button[hidden] { display: none; }
.ui-tabs.ui-tabs button:first-child { border-radius: 18px 0 0 4px; }
.ui-tabs.ui-tabs button:last-child { border-radius: 0 18px 4px 0; }
.ui-tabs.ui-tabs button.on { background: var(--ui-accent); color: var(--ui-on); }

/* ── Frame on top of a view: bar, modes, compass ───────────────────── */
.ui-frame { position: absolute; inset: 8px calc(env(safe-area-inset-right, 0px) + 8px) auto calc(env(safe-area-inset-left, 0px) + 8px); z-index: 1010; pointer-events: none; }
.ui-frame > * { pointer-events: auto; }
.ui-rail { display: flex; flex-direction: column; gap: 4px; width: 70px; margin-top: 6px; }
.ui-rail button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; height: 50px; padding: 0; border: 0;
  border-left: 5px solid var(--m); background: var(--ui-panel); color: var(--ui-ink); font: 500 14px/1.1 var(--ui-cond); cursor: pointer; }
.ui-rail svg { color: var(--m); flex: none; }
.ui-rail button[aria-pressed="true"] svg { color: inherit; }
.ui-rail button:last-child { border-radius: 0 0 0 18px; }
.ui-rail button[aria-pressed="true"] { background: var(--m); color: var(--ui-on); }
.ui-rail.folded button:not([aria-pressed="true"]) { display: none; }
.ui-rail.folded button { border-radius: 0 0 0 18px; }
.ui-round { position: absolute; right: 0; top: 48px; display: flex; flex-direction: column; gap: 8px; }
.ui-round button { display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border-radius: 22px; border: 1px solid var(--ui-line);
  background: var(--ui-panel); color: var(--ui-ink); font: 24px/1 var(--ui-font); cursor: pointer; }
.ui-round button[aria-pressed="true"] { background: var(--ui-accent); border-color: var(--ui-accent); color: var(--ui-on); }
@media (max-height: 460px) { .ui-round { flex-direction: row; } }
@media (max-height: 460px) { .ui-rail { gap: 2px; width: 108px; } .ui-rail button { height: 36px; flex-direction: row; justify-content: flex-start; gap: 8px; padding-left: 8px; } }
.ui-tape { display: block; margin: 6px auto 0; width: min(300px, calc(100% - 156px)); height: 36px; pointer-events: none;
  filter: drop-shadow(0 1px 2px rgba(0,0,0,.9)); }
.ui-tape + .ui-rail { margin-top: -30px; }
.ui-frame-hint { width: max-content; max-width: 80%; margin: 4px auto 0; padding: 6px 14px; border-radius: 18px; pointer-events: none;
  background: var(--ui-panel); border: 1px solid var(--ui-warn); color: var(--ui-ink); font-size: 14px; text-align: center; }
.ui-frame-hint[hidden], .ui-tape[hidden] { display: none; }
.ui-menu { z-index: 3; position: absolute; right: 0; top: 46px; min-width: 190px; padding: 6px; border-radius: 4px 0 18px 18px;
  background: var(--ui-panel); border: 1px solid var(--ui-line); box-shadow: 0 8px 28px var(--ui-shadow); }
.ui-menu[hidden] { display: none; }
.ui-menu button { display: block; width: 100%; min-height: 44px; padding: 0 14px; border: 0; border-left: 4px solid transparent;
  background: none; color: var(--ui-ink); font: 15px var(--ui-font); text-align: left; cursor: pointer; }
.ui-menu button[aria-checked="true"] { border-left-color: var(--ui-accent); background: var(--ui-raised); }

/* ── Read-out of one object (scanner, map card) ────────────────────── */
.ui-map-card { position: absolute; left: 8px; right: 8px; bottom: 10px; z-index: 1010; max-width: 560px; margin: 0 auto;
  box-shadow: 0 8px 28px var(--ui-shadow); }
.ui-map-card[hidden] { display: none; }
.sc-target { background: var(--ui-panel); color: var(--ui-ink); border: 1px solid var(--ui-line); border-left: 6px solid var(--ui-accent);
  border-radius: 4px 14px 14px 4px; padding: 11px 14px 12px; font-family: var(--ui-font); }
.sc-target-empty { color: var(--ui-dim); font-size: 14px; }
.sc-t-head { display: flex; justify-content: space-between; gap: 12px; }
.sc-t-title { min-width: 0; flex: 1; }
.sc-t-head h2 { margin: 0; font-size: 21px; font-weight: 600; line-height: 1.15; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sc-t-sub, .sc-t-origin { color: var(--ui-dim); font-size: 13.5px; }
.sc-t-origin { text-align: right; flex: 0 1 42%; }
.sc-t-values { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 9px 0 10px; }
/* 44 px to hit, visually only the sign. */
.sc-t-release { flex: none; width: 44px; height: 44px; margin: -11px -14px 0 -8px; border: 0; background: none;
  color: var(--ui-dim); font-size: 18px; cursor: pointer; }
.sc-t-values small { display: block; color: var(--ui-dim); font-size: 13px; }
.sc-t-values strong { font: 500 27px/1.1 var(--ui-cond); font-variant-numeric: tabular-nums; }
.sc-t-values em { font: normal 14px var(--ui-cond); color: var(--ui-dim); margin-left: 3px; }
.sc-t-desc { margin: 0 0 10px; color: var(--ui-dim); font-size: 14px; line-height: 1.4;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sc-t-desc[hidden], .sc-t-image[hidden] { display: none; }
.sc-t-image { display: block; margin: 0 0 10px; }
.sc-t-image img { display: block; max-width: 100%; max-height: 150px; border-radius: 10px; }
.sc-t-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sc-btn { flex: 1 1 28%; min-height: 44px; padding: 4px 12px; border-radius: 22px; border: 1.5px solid var(--ui-accent);
  background: none; color: var(--ui-ink); font: 15px var(--ui-font); cursor: pointer; }
.sc-btn-primary { background: var(--ui-accent); color: var(--ui-on); font-weight: 600; }
.sc-btn:disabled { opacity: .5; }

/* ── AR: card and buttons for the aimed object ─────────────────────── */
.ar-bottom { position: absolute; left: 8px; right: 8px; bottom: 10px; z-index: 1005; max-width: 560px; margin: 0 auto; pointer-events: none; }
.ar-object-aura { background: var(--ui-panel); color: var(--ui-ink); border: 1px solid var(--ui-line); border-left: 6px solid var(--ui-accent);
  border-radius: 4px 14px 14px 4px; padding: 11px 14px 12px; font: 14px/1.4 var(--ui-font); }
.ar-object-aura h2 { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.15; overflow-wrap: anywhere; }
.ar-aura-kind, .ar-aura-note { color: var(--ui-dim); }
.ar-aura-note { margin: 7px 0 0; }
.ar-aura-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
.ar-aura-chips span { padding: 2px 9px; font-size: 13px; background: var(--ui-raised); border-left: 3px solid var(--c); border-radius: 3px 10px 10px 3px; }
.ar-reticle { position: absolute; left: 50%; top: 50%; width: 64px; height: 64px; transform: translate(-50%, -50%); z-index: 999; pointer-events: none;
  filter: drop-shadow(0 0 2px rgba(0,0,0,.9)); --w: rgba(255,255,255,.95);
  background: linear-gradient(var(--w) 0 0) 0 0 / 16px 2px, linear-gradient(var(--w) 0 0) 0 0 / 2px 16px, linear-gradient(var(--w) 0 0) 100% 0 / 16px 2px,
    linear-gradient(var(--w) 0 0) 100% 0 / 2px 16px, linear-gradient(var(--w) 0 0) 0 100% / 16px 2px, linear-gradient(var(--w) 0 0) 0 100% / 2px 16px,
    linear-gradient(var(--w) 0 0) 100% 100% / 16px 2px, linear-gradient(var(--w) 0 0) 100% 100% / 2px 16px, radial-gradient(circle, var(--w) 2px, transparent 2.5px);
  background-repeat: no-repeat; }
.ajna-quickactions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; pointer-events: auto; }
.ajna-quickactions .sc-btn:not(.sc-btn-primary) { background: var(--ui-panel); }

/* ── Switches and sliders ──────────────────────────────────────────── */
.ui-sheet input[type="checkbox"], .settings-view input[type="checkbox"], .device-modal input[type="checkbox"] {
  appearance: none; -webkit-appearance: none; flex: none; position: relative; width: 48px !important; min-height: 0; height: 28px; padding: 0; margin: 0;
  border-radius: 14px; border: 1px solid var(--ui-line); background: var(--ui-raised); cursor: pointer; }
.ui-sheet input[type="checkbox"]::after, .settings-view input[type="checkbox"]::after, .device-modal input[type="checkbox"]::after {
  content: ""; position: absolute; left: 3px; top: 3px; width: 20px; height: 20px; border-radius: 10px; background: var(--ui-dim);
  transition: transform 120ms; }
.ui-sheet input[type="checkbox"]:checked, .settings-view input[type="checkbox"]:checked, .device-modal input[type="checkbox"]:checked {
  background: var(--ui-accent); border-color: var(--ui-accent); }
.ui-sheet input[type="checkbox"]:checked::after, .settings-view input[type="checkbox"]:checked::after, .device-modal input[type="checkbox"]:checked::after {
  transform: translateX(20px); background: var(--ui-on); }
.ui-sheet select { min-height: 40px; min-width: 0; max-width: 100%; box-sizing: border-box; padding: 6px 10px; border-radius: 10px;
  border: 1px solid var(--ui-line); background: var(--ui-field); color: var(--ui-ink); font: inherit; }
.ui-sheet input[type="color"] { height: 40px; min-height: 40px; padding: 4px; border-radius: 10px; border: 1px solid var(--ui-line); background: var(--ui-field); }
.ui-sheet input[type="checkbox"]:disabled { opacity: .45; }
.settings-view input[type="range"], .ui-sheet input[type="range"] {
  appearance: none; -webkit-appearance: none; height: 28px; margin: 0; background: none; cursor: pointer; }
.settings-view input[type="range"]::-webkit-slider-runnable-track, .ui-sheet input[type="range"]::-webkit-slider-runnable-track {
  height: 6px; border-radius: 3px; background: var(--ui-line); }
.settings-view input[type="range"]::-webkit-slider-thumb, .ui-sheet input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; width: 24px; height: 24px; margin-top: -9px; border-radius: 12px; border: 3px solid var(--ui-accent); background: var(--ui-ink); }
.ui-sheet input[type="radio"], .settings-view input[type="radio"], .device-modal input[type="radio"] { accent-color: var(--ui-accent); width: 20px; height: 20px; }
@media (prefers-reduced-motion: reduce) { .ui-sheet *, .ui-frame *, .settings-view * { transition: none !important; } }
`
