// FrameSource — one place that hands the detectors a small CPU image of the
// camera, whichever element currently shows it:
//   • passthrough mode: the <video> of ArPassthrough
//   • SLAM mode: the 8th Wall canvas ('slam-camerafeed')
// The caller never learns which one it was, except for mapping detections back
// onto the screen (toScreen), because the two are displayed differently
// (video: object-fit cover; canvas: stretched to the view).
//
// Size is a pixel budget on the LONG edge (640 ≙ 640×360 in both orientations):
// the detector's cost is per pixel, and the spike showed that grabbing the frame
// costs more than detecting it when the camera delivers a large image.

export class FrameSource {
  /** @param {{getVideo:()=>HTMLVideoElement|null, getCanvas:()=>HTMLCanvasElement|null, longEdge?:number}} o */
  constructor({ getVideo, getCanvas, longEdge = 640 }) {
    this.getVideo = getVideo || (() => null)
    this.getCanvas = getCanvas || (() => null)
    this.longEdge = longEdge
    this._proc = null
    this._ctx = null
  }

  /** Current source element and its pixel size, or null when no camera shows. */
  source() {
    const c = this.getCanvas?.()
    if (c && c.width > 0 && c.height > 0 && c.isConnected !== false) return { el: c, kind: 'canvas', w: c.width, h: c.height }
    const v = this.getVideo?.()
    if (v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) return { el: v, kind: 'video', w: v.videoWidth, h: v.videoHeight }
    return null
  }

  /**
   * Downscale the current frame into an ImageData.
   * @returns {{img:ImageData, width:number, height:number, kind:string, srcW:number, srcH:number, grabMs:number}|null}
   */
  grab() {
    const s = this.source()
    if (!s) return null
    const scale = this.longEdge / Math.max(s.w, s.h)
    const width = Math.max(1, Math.round(s.w * scale)), height = Math.max(1, Math.round(s.h * scale))
    if (!this._proc) {
      this._proc = document.createElement('canvas')
      this._ctx = this._proc.getContext('2d', { willReadFrequently: true })
    }
    if (this._proc.width !== width || this._proc.height !== height) { this._proc.width = width; this._proc.height = height }
    const t0 = performance.now()
    let img
    try {
      this._ctx.drawImage(s.el, 0, 0, width, height)
      img = this._ctx.getImageData(0, 0, width, height)
    } catch (e) {
      return null   // tainted or not yet drawable
    }
    return { img, width, height, kind: s.kind, srcW: s.w, srcH: s.h, grabMs: performance.now() - t0 }
  }

  /**
   * Processing-image point → CSS pixels of the view the source is shown in.
   * @param {{kind:string, width:number, height:number, srcW:number, srcH:number}} frame
   */
  toScreen(frame, x, y, viewW, viewH) {
    if (frame.kind === 'canvas') {
      return { x: x / frame.width * viewW, y: y / frame.height * viewH }
    }
    // video with object-fit: cover — uniform scale to fill, centred crop
    const sc = Math.max(viewW / frame.srcW, viewH / frame.srcH)
    const ox = (viewW - frame.srcW * sc) / 2, oy = (viewH - frame.srcH * sc) / 2
    const k = frame.srcW / frame.width
    return { x: ox + x * k * sc, y: oy + y * k * sc }
  }
}
