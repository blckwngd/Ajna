// Tests for ArucoTracking's view mapping: where the camera image is shown
// decides where outlines are drawn and where a tap hits a tag — once over the
// whole view in the flat AR view, once per eye in the stereo split.

import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.window ||= { innerWidth: 900, innerHeight: 408, devicePixelRatio: 1 }
globalThis.localStorage ||= { getItem: () => null, setItem() {} }
const { ArucoTracking } = await import('./ArucoTracking.js')

const rect = (left, top, width, height) => ({ left, top, width, height })
const mkVideo = (r, cls = '') => ({ classList: { contains: (c) => cls.split(' ').includes(c) }, getBoundingClientRect: () => r, parentNode: null })
const mkPassthrough = (...rects) => {
  const vids = rects.map((r, i) => mkVideo(r, i ? 'stereo-right-eye' : ''))
  const parent = { querySelectorAll: () => vids }
  for (const v of vids) v.parentNode = parent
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
  const t = mk(mkPassthrough(rect(0, 0, 900, 408)))
  assert.deepEqual(t._viewBoxes(frame, 900, 408, null), [{ x: 0, y: 0, w: 900, h: 408 }])
  // cover: scale 0.46875, crop 49 px top → centre (265,205) of the frame lands at (373, 239)
  assert.equal(t.tapTest(373, 239)?.kind, 'known')
  assert.equal(t.tapTest(163, 232), null)
})

test('stereo split: one box per eye, the tag is hit in each half and no longer at the full-width spot', () => {
  const t = mk(mkPassthrough(rect(0, 0, 450, 408), rect(450, 0, 450, 408)))
  assert.deepEqual(t._viewBoxes(frame, 900, 408, null), [{ x: 0, y: 0, w: 450, h: 408 }, { x: 450, y: 0, w: 450, h: 408 }])
  // cover per half: scale 0.3778, crop 138 px left → centre lands at (163, 232) and (613, 232)
  assert.equal(t.tapTest(163, 232)?.kind, 'known')
  assert.equal(t.tapTest(613, 232)?.kind, 'known')
  assert.equal(t.tapTest(373, 239), null, 'the old full-width mapping misses')
})

test('a frame from the engine canvas, or no video: the whole view', () => {
  const t = mk(mkPassthrough(rect(0, 0, 450, 408), rect(450, 0, 450, 408)))
  assert.deepEqual(t._viewBoxes({ kind: 'canvas', width: 900, height: 408 }, 900, 408, null), [{ x: 0, y: 0, w: 900, h: 408 }])
  const t2 = mk(null)
  assert.deepEqual(t2._viewBoxes(frame, 900, 408, null), [{ x: 0, y: 0, w: 900, h: 408 }])
})
