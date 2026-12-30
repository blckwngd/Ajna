// compassTape — the strip with the bearing at the top of scanner and AR.

import { t } from './i18n.js'
import { windName } from './scanReadings.js'

export const TAPE_H = 40
export const CANVAS_FONT = '"Bahnschrift", "Roboto Condensed", sans-serif-condensed, system-ui, sans-serif'
const PX_PER_DEG = 2.7

/** Text with an outline, so it reads on any background. */
export function outlinedText(ctx, text, { x, y, align = 'left', color, outline, px }) {
  ctx.save()
  ctx.font = `500 ${px}px ${CANVAS_FONT}`
  ctx.textAlign = align
  ctx.lineJoin = 'round'
  ctx.lineWidth = 4
  ctx.strokeStyle = outline
  ctx.strokeText(text, x, y)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
  ctx.restore()
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{W:number, heading:number|null, accent:string, ground?:string|null,
 *          ink:string, dim:string, on:string, outline:string}} o
 *   `ground` fills the strip; without it the tape floats over the picture.
 */
export function drawTape(ctx, { W, heading, accent, ground = null, ink, dim, on, outline }) {
  const cx = W / 2, h = heading ?? 0
  if (ground) {
    ctx.globalAlpha = 0.9
    ctx.fillStyle = ground
    ctx.fillRect(0, 0, W, TAPE_H)
    ctx.globalAlpha = 1
  }
  ctx.strokeStyle = dim
  ctx.lineWidth = 1
  const span = Math.ceil(W / 2 / PX_PER_DEG / 5) * 5
  for (let d = Math.ceil((h - span) / 5) * 5; d <= h + span; d += 5) {
    const x = cx + (d - h) * PX_PER_DEG
    if (x < 8 || x > W - 8) continue
    const deg = ((d % 360) + 360) % 360
    ctx.beginPath(); ctx.moveTo(x, TAPE_H); ctx.lineTo(x, deg % 15 ? TAPE_H - 5 : TAPE_H - 9); ctx.stroke()
    if (deg % 45 === 0 && Math.abs(x - cx) > 34) {
      outlinedText(ctx, windName(deg), { x, y: 25, align: 'center', color: ink, outline, px: 14 })
    }
  }
  // Without a compass north is simply up; no invented degrees.
  ctx.fillStyle = heading === null ? dim : accent
  ctx.beginPath(); ctx.roundRect(cx - 27, 5, 54, 24, 12); ctx.fill()
  ctx.beginPath(); ctx.moveTo(cx - 5, 30); ctx.lineTo(cx + 5, 30); ctx.lineTo(cx, 38); ctx.fill()
  ctx.fillStyle = on
  ctx.font = `600 16px ${CANVAS_FONT}`
  ctx.textAlign = 'center'
  ctx.fillText(heading === null ? t('N') : `${Math.round(h) % 360}°`, cx, 23)
}
