// Tests for ArucoTracking's view mapping: where the camera image is shown
// decides where outlines are drawn and where a tap hits a tag — once over the
// whole view in the flat AR view, once per eye in the stereo split.

import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.window ||= { innerWidth: 900, innerHeight: 408, devicePixelRatio: 1 }
globalThis.localStorage ||= { getItem: () => null, setItem() {} }
const { ArucoTracking } = await import('./ArucoTracking.js')

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
const mkEl = (r, cls = '') => ({ classList: { contains: (c) => cls.split(' ').includes(c) }, getBoundingClientRect: () => r, parentNode: null })
/** eyes: [{video: rect, box?: rect}] — with `box` the video sits in a clipping box (the stereo split). */
const mkPassthrough = (...eyes) => {
  const container = { querySelectorAll: () => vids }
  const vids = eyes.map((e, i) => {
    const v = mkEl(e.video, i ? 'stereo-right-eye' : '')
    if (e.box) { const w = mkEl(e.box, 'stereo-eye-video'); w.parentNode = container; v.parentNode = w } else v.parentNode = container
    return v
  })
  return { enabled: true, video: vids[0] }
}
// A real detection from the phone (26.11.2026): 640×360 frame of a 1920×1080 stream.
const frame = { kind: 'video', width: 640, height: 360, srcW: 1920, srcH: 1080 }
const corners = [{ x: 227, y: 169 }, { x: 301, y: 169 }, { x: 302, y: 242 }, { x: 230, y: 242 }]
const mk = (passthrough) => {
  const t = new ArucoTracking({ arPassthrough: passthrough, geo: {}, getRecordName: (id) => id })
  clearInterval(t._timer)   // the candidate tick would keep node alive
  t._last = { at: performance.now(), frame, detections: [{ key: 'ARUCO_MIP_36h12:17', objId: 'o1', corners }], unknown: [] }
  return t
}

test('flat view: one box, the tag is hit where the cover crop puts it', () => {
  const t = mk(mkPassthrough({ video: rect(0, 0, 900, 408) }))
  assert.deepEqual(t._viewBoxes(frame, 900, 408, null), [{ x: 0, y: 0, w: 900, h: 408, clip: { x: 0, y: 0, w: 900, h: 408 } }])
  // cover: scale 0.46875, crop 49 px top → centre (265,205) of the frame lands at (373, 239)
  assert.equal(t.tapTest(373, 239)?.kind, 'known')
  assert.equal(t.tapTest(163, 232), null)
})

test('stereo split: the copies reach beyond their eye boxes; mapping by the copy, clip by the box', () => {
  // StereoView's layout for 1920×1080 in 900×408 at eyeScale 0.5: 450 × 253.1 px, left eye at x 34.2, right eye at 450 − 34.2
  const t = mk(mkPassthrough({ video: rect(34.2, 77.4, 450, 253.1), box: rect(0, 0, 450, 408) }, { video: rect(415.8, 77.4, 450, 253.1), box: rect(450, 0, 450, 408) }))
  const boxes = t._viewBoxes(frame, 900, 408, null)
  assert.deepEqual(boxes.map(b => [b.x, b.w, b.clip.x, b.clip.w]), [[34.2, 450, 0, 450], [415.8, 450, 450, 450]])
  // scale 0.234375: the tag's centre (265, 205) of the 640 frame → +186.3 / +144.1 from the copy's corner
  assert.equal(t.tapTest(220, 221)?.kind, 'known', 'left eye')
  assert.equal(t.tapTest(602, 221)?.kind, 'known', 'right eye')
  assert.equal(t.tapTest(163, 232), null, 'the centred-copy mapping misses')
  assert.equal(t.tapTest(373, 239), null, 'the full-width mapping misses')
})

test('a frame from the engine canvas, or no video: the whole view', () => {
  const t = mk(mkPassthrough({ video: rect(34.2, 77.4, 450, 253.1), box: rect(0, 0, 450, 408) }, { video: rect(415.8, 77.4, 450, 253.1), box: rect(450, 0, 450, 408) }))
  const all = { x: 0, y: 0, w: 900, h: 408 }
  assert.deepEqual(t._viewBoxes({ kind: 'canvas', width: 900, height: 408 }, 900, 408, null), [{ ...all, clip: all }])
  const t2 = mk(null)
  assert.deepEqual(t2._viewBoxes(frame, 900, 408, null), [{ ...all, clip: all }])
})
