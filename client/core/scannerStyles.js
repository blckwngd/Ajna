// scannerStyles — look of the scanner tab. Two themes: dark, and a light one
// for bright sunlight. The accent colour comes from the active mode.

export const SCANNER_CSS = `
.sc-root {
  --sc-bg: #0b0f14; --sc-panel: #131a22; --sc-ink: #e6ebf0; --sc-dim: #94a3b3; --sc-line: #26313d;
  --sc-on: #0b0f14;
  --sc-cond: "Bahnschrift Condensed", "Roboto Condensed", sans-serif-condensed, system-ui, sans-serif;
  position: absolute; inset: 0; container-type: size; overflow: hidden;
  background: var(--sc-bg); color: var(--sc-ink); font-size: 15px;
}
.sc-root[data-theme="light"] {
  --sc-bg: #eef1f3; --sc-panel: #fff; --sc-ink: #17212b; --sc-dim: #52606d; --sc-line: #c5cdd5; --sc-on: #fff;
}
.sc-root button { font-family: inherit; -webkit-tap-highlight-color: transparent; }
.sc-root button:focus-visible { outline: 2px solid var(--sc-ink); outline-offset: 2px; }
.sc-body { position: absolute; inset: 0; display: flex; flex-direction: column; padding: 8px 8px 0; box-sizing: border-box; }

/* Frame: title bar and mode rail joined by one bend. */
.sc-frame { flex: none; height: clamp(250px, 56cqh, 460px); display: grid;
  grid-template: 36px minmax(0, 1fr) / 68px minmax(0, 1fr); column-gap: 8px; position: relative; }
.sc-bar { grid-column: 1 / -1; display: flex; gap: 4px; font: 500 14px var(--sc-cond); }
.sc-title { flex: 1; min-width: 0; display: flex; align-items: center; padding-left: 84px; background: var(--sc-accent);
  color: var(--sc-on); border-radius: 26px 0 0 0; font: 600 19px var(--sc-cond); letter-spacing: .06em;
  text-transform: uppercase; white-space: nowrap; overflow: hidden; }
.sc-seg { display: flex; align-items: center; justify-content: center; padding: 0 12px; background: var(--sc-panel);
  border: 1px solid var(--sc-line); color: var(--sc-ink); white-space: nowrap; font: inherit; }
.sc-theme { width: 48px; padding: 0; border-radius: 0 18px 18px 0; cursor: pointer; font-size: 17px; }
.sc-rail { display: flex; flex-direction: column; gap: 4px; min-height: 0; position: relative; }
.sc-bend { flex: none; height: 26px; background: var(--sc-accent); position: relative; }
.sc-bend::after { content: ""; position: absolute; left: 100%; top: 0; width: 18px; height: 18px;
  background: radial-gradient(circle at 100% 100%, transparent 17.5px, var(--sc-accent) 18px); }
.sc-mode { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 2px; padding: 0; border: 0; border-left: 5px solid var(--m); background: var(--sc-panel); color: var(--sc-ink);
  font: 500 13.5px var(--sc-cond) !important; cursor: pointer; }
.sc-mode svg { color: var(--m); flex: none; }
.sc-mode:last-child { border-radius: 0 0 0 20px; }
.sc-mode[aria-pressed="true"] { background: var(--m); color: var(--sc-on); }
.sc-mode[aria-pressed="true"] svg { color: inherit; }

.sc-scope { position: relative; min-height: 0; margin-top: 10px; border: 1px solid var(--sc-line);
  border-radius: 16px 16px 16px 4px; overflow: hidden; }
.sc-scope canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
/* Top, not bottom: the handle of the button dock sits at the middle of the screen edge. */
.sc-zoom { position: absolute; right: 6px; top: 46px; display: flex; flex-direction: column; gap: 6px; }
.sc-zoom button { width: 44px; height: 44px; border-radius: 22px; border: 1px solid var(--sc-line);
  background: var(--sc-panel); color: var(--sc-ink); font-size: 22px; line-height: 1; cursor: pointer; }
.sc-zoom button:disabled { opacity: .4; }

/* Read-out and list scroll together. */
.sc-lower { flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain;
  margin-top: 10px; padding-bottom: 16px; }
.sc-target { background: var(--sc-panel); border: 1px solid var(--sc-line); border-left: 5px solid var(--sc-accent);
  border-radius: 4px 14px 14px 4px; padding: 11px 14px 12px; margin-bottom: 6px; }
.sc-target-empty { color: var(--sc-dim); font-size: 14px; }
.sc-t-head { display: flex; justify-content: space-between; gap: 12px; }
.sc-t-title { min-width: 0; flex: 1; }
.sc-t-head h2 { margin: 0; font-size: 21px; font-weight: 600; line-height: 1.15; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sc-t-sub, .sc-t-origin { color: var(--sc-dim); font-size: 13.5px; }
.sc-t-origin { text-align: right; flex: 0 1 42%; }
.sc-t-values { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 9px 0 10px; }
/* 44 px to hit, visually only the sign. */
.sc-t-release { flex: none; width: 44px; height: 44px; margin: -11px -14px 0 -8px; border: 0; background: none;
  color: var(--sc-dim); font-size: 18px; cursor: pointer; }
.sc-t-values small { display: block; color: var(--sc-dim); font-size: 13px; }
.sc-t-values strong { font: 500 27px/1.1 var(--sc-cond); font-variant-numeric: tabular-nums; }
.sc-t-values em { font: normal 14px var(--sc-cond); color: var(--sc-dim); margin-left: 3px; }
.sc-t-desc { margin: 0 0 10px; color: var(--sc-dim); font-size: 14px; line-height: 1.4;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sc-t-desc[hidden] { display: none; }
.sc-t-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sc-btn { flex: 1 1 28%; min-height: 44px; padding: 4px 12px; border-radius: 22px; border: 1.5px solid var(--sc-accent);
  background: none; color: var(--sc-ink); font-size: 15px; cursor: pointer; }
.sc-btn-primary { background: var(--sc-accent); color: var(--sc-on); font-weight: 600; }
.sc-btn:disabled { opacity: .5; }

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
