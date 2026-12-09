// ArucoCalibrationHud — the small panel in the AR view that guides the focal
// length calibration with the printed tag sheet (print.html?ids=0-11&mm=30):
// show the sheet tilted from several directions, watch the counter, accept.
// Math and storage live in MarkerCalibration.js, the loop in ArucoTracking.

import { t } from './i18n.js'

export class ArucoCalibrationHud {
  /** @param {{tracking:object, parent?:HTMLElement, onDone?:(result:object|null, saved:boolean)=>void}} o */
  constructor({ tracking, parent, onDone }) {
    this.tracking = tracking
    this.parent = parent || document.body
    this.onDone = onDone || (() => {})
    this._root = null
  }

  get active() { return !!this._root }

  /** Why no calibration can run now, or null: with the engine running the
   *  picture is ITS canvas — its own camera choice (the ultra-wide on the
   *  Fairphone 5) and crop, focal length from its intrinsics. A sheet
   *  measurement there would land on the wrong camera and overwrite the
   *  passthrough's fallback value (09.12.2026). */
  blockedReason() {
    return this.tracking.tracker?.active ? t('Zum Kalibrieren SLAM ausschalten – mit SLAM wählt die Engine die Kamera.') : null
  }

  start() {
    if (this._root) return
    this._blocked = this.blockedReason()
    const root = document.createElement('div')
    root.className = 'aruco-calib'
    Object.assign(root.style, {
      position: 'absolute', left: '12px', right: '12px', bottom: '84px', zIndex: '5',
      background: 'rgba(0,0,0,0.72)', color: '#fff', borderRadius: '10px', padding: '10px 12px',
      font: '13px/1.4 system-ui, sans-serif', pointerEvents: 'auto',
    })
    root.innerHTML =
      `<div style="font-weight:600;margin-bottom:4px">${t('Kamera kalibrieren')}</div>` +
      `<div class="aruco-calib-hint" style="opacity:.85">${t('Das gedruckte Tag-Blatt schräg aus mehreren Richtungen zeigen, 30–60 cm entfernt.')}</div>` +
      `<div class="aruco-calib-status" style="margin-top:6px;font-family:ui-monospace,monospace;white-space:pre-wrap">…</div>` +
      `<div style="display:flex;gap:8px;margin-top:8px">` +
      `<button type="button" class="aruco-calib-ok" disabled style="flex:1;padding:8px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;font:inherit">${t('Übernehmen')}</button>` +
      `<button type="button" class="aruco-calib-cancel" style="flex:1;padding:8px;border:0;border-radius:8px;background:#334155;color:#fff;font:inherit">${t('Abbrechen')}</button>` +
      `</div>`
    this.parent.appendChild(root)
    this._root = root
    this._status = root.querySelector('.aruco-calib-status')
    this._ok = root.querySelector('.aruco-calib-ok')
    this._ok.addEventListener('click', () => this.finish(true))
    root.querySelector('.aruco-calib-cancel').addEventListener('click', () => this.finish(false))
    if (this._blocked) {
      root.querySelector('.aruco-calib-hint').textContent = this._blocked
      this._status.textContent = ''
      this._ok.style.display = 'none'
      return
    }
    this.tracking.startCalibration({ onUpdate: (s) => this._render(s) })
  }

  _render(s) {
    if (!this._root || !s) return
    const now = s.known < 2 ? t('Mindestens zwei Tags des Blatts ins Bild nehmen.')
      : s.why === 'rms' ? t('Ecken passen nicht zum Blatt — ist es das Blatt mit den IDs 0 bis 11?')
      : s.why === 'tilt' ? t('Zu flach — Telefon weiter kippen.')
      : s.ok ? `${t('Neigung')} ${s.tilt.toFixed(0)}° ✓` : '…'
    const result = s.f
      ? `${t('Brennweite')} ${s.fn.toFixed(3)} × ${t('Bildkante')} · ${s.accepted} ${t('Bilder')}`
      : `${s.accepted} ${t('Bilder')}`
    this._status.textContent = `${now}\n${result}`
    this._ok.disabled = !s.ready
    if (s.ready) this._ok.style.background = '#16a34a'
  }

  finish(save) {
    if (!this._root) return
    this._root.remove(); this._root = null
    if (this._blocked) { this._blocked = null; return }
    const result = this.tracking.finishCalibration(save)
    this.onDone(result, !!save && !!result?.fn)
  }
}
