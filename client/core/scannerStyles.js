// scannerStyles — look of the scanner tab. Colours come from
// theme.js, the accent from the active mode; the read-out is in uiStyles.js.

export const SCANNER_CSS = `
.sc-root {
  position: absolute; inset: 0; container-type: size; overflow: hidden;
  background: var(--ui-bg); color: var(--ui-ink); font-size: 15px;
}
.sc-root button { font-family: inherit; -webkit-tap-highlight-color: transparent; }
.sc-root button:focus-visible { outline: 2px solid var(--ui-ink); outline-offset: 2px; }
.sc-body { position: absolute; inset: 0; display: flex; flex-direction: column; padding: 8px 8px 0; box-sizing: border-box; }

/* Frame: title bar and mode rail joined by one bend. */
.sc-frame { flex: none; height: clamp(250px, 56cqh, 460px); display: grid;
  grid-template: 36px minmax(0, 1fr) / 68px minmax(0, 1fr); column-gap: 8px; position: relative; }
.sc-bar { grid-column: 1 / -1; display: flex; gap: 4px; font: 500 14px var(--ui-cond); }
.sc-title { flex: 1; min-width: 0; display: flex; align-items: center; padding-left: 84px; background: var(--ui-accent);
  color: var(--ui-on); border-radius: 26px 0 0 0; font: 600 19px var(--ui-cond); letter-spacing: .06em;
  text-transform: uppercase; white-space: nowrap; overflow: hidden; }
.sc-seg { display: flex; align-items: center; justify-content: center; padding: 0 12px; background: var(--ui-panel);
  border: 1px solid var(--ui-line); color: var(--ui-ink); white-space: nowrap; font: inherit; }
.sc-theme { width: 48px; padding: 0; border-radius: 0 18px 18px 0; cursor: pointer; font-size: 17px; }
.sc-rail { display: flex; flex-direction: column; gap: 4px; min-height: 0; position: relative; }
.sc-bend { flex: none; height: 26px; background: var(--ui-accent); position: relative; }
.sc-bend::after { content: ""; position: absolute; left: 100%; top: 0; width: 18px; height: 18px;
  background: radial-gradient(circle at 100% 100%, transparent 17.5px, var(--ui-accent) 18px); }
.sc-mode { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 2px; padding: 0; border: 0; border-left: 5px solid var(--m); background: var(--ui-panel); color: var(--ui-ink);
  font: 500 13.5px var(--ui-cond) !important; cursor: pointer; }
.sc-mode svg { color: var(--m); flex: none; }
.sc-mode:last-child { border-radius: 0 0 0 20px; }
.sc-mode[aria-pressed="true"] { background: var(--m); color: var(--ui-on); }
.sc-mode[aria-pressed="true"] svg { color: inherit; }

.sc-scope { position: relative; min-height: 0; margin-top: 10px; border: 1px solid var(--ui-line);
  border-radius: 16px 16px 16px 4px; overflow: hidden; }
.sc-scope canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
/* Top, not bottom: the handle of the button dock sits at the middle of the screen edge. */
.sc-zoom { position: absolute; right: 6px; top: 46px; display: flex; flex-direction: column; gap: 6px; }
.sc-zoom button { width: 44px; height: 44px; border-radius: 22px; border: 1px solid var(--ui-line);
  background: var(--ui-panel); color: var(--ui-ink); font-size: 22px; line-height: 1; cursor: pointer; }
.sc-zoom button:disabled { opacity: .4; }
.sc-pocket { position: absolute; left: 6px; top: 46px; display: flex; align-items: center; gap: 6px; height: 44px;
  padding: 0 14px 0 11px; border-radius: 22px; border: 1px solid var(--ui-line); background: var(--ui-panel);
  color: var(--ui-ink); font: 500 14px var(--ui-cond); cursor: pointer; }
.sc-pocket[hidden] { display: none; }
.sc-pocket[aria-pressed="true"] { background: var(--ui-accent); border-color: var(--ui-accent); color: var(--ui-on); }

/* Read-out and list scroll together. */
.sc-lower { flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain;
  margin-top: 10px; padding-bottom: 16px; }
.sc-target { margin-bottom: 6px; }

/* Low screens: symbols only. The names stay for screen readers. */
@container (max-height: 660px) {
  .sc-mode span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
/* Landscape: scope left, read-out right. */
@container (min-aspect-ratio: 1.2) {
  .sc-body { flex-direction: row; gap: 10px; padding-bottom: 8px; }
  .sc-frame { height: auto; flex: 0 0 55%; }
  .sc-lower { margin-top: 0; }
}
`
