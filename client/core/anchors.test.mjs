// Tests for client/core/anchors.js — reading an object's anchor (tag list).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { anchorOf, arucoTagsOf, imageTagsOf, arucoKey, normalizePose, DEFAULT_DICT } from './anchors.js'

test('legacy state.marker reads as one image tag with identity pose', () => {
  const a = anchorOf({ id: 'x', state: { marker: { image: 'https://h/p.jpg', widthM: 0.42, heightM: 0.3, headingDeg: 90, alt: 1.5 } } })
  assert.equal(a.mode, 'fixed')
  assert.equal(a.tags.length, 1)
  assert.deepEqual(a.tags[0], { kind: 'image', image: 'https://h/p.jpg', sizeM: 0.42, heightM: 0.3, pose: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 } })
  assert.deepEqual(a.legacy, { headingDeg: 90, alt: 1.5 })
})

test('legacy marker without width is no anchor', () => {
  assert.equal(anchorOf({ state: { marker: { image: 'https://h/p.jpg' } } }), null)
  assert.equal(anchorOf({ state: {} }), null)
  assert.equal(anchorOf(null), null)
})

test('state.anchor: tags are normalised, broken entries dropped, every tag has a pose', () => {
  const a = anchorOf({ state: { anchor: { mode: 'mobile', tags: [
    { kind: 'aruco', id: 17, sizeM: 0.06 },
    { kind: 'aruco', dict: 'ARUCO', id: '3', sizeM: '0.1', pose: { x: 0.5, ry: 90 } },
    { kind: 'aruco', id: -1, sizeM: 0.06 },          // invalid id
    { kind: 'aruco', id: 4 },                         // no size
    { kind: 'image', image: 'https://h/a.jpg', sizeM: 0.3, pose: { z: 1 } },
    { kind: 'image', sizeM: 0.3 },                    // no image
    { kind: 'sonstwas', sizeM: 1 },
    null,
  ] } } })
  assert.equal(a.mode, 'mobile')
  assert.equal(a.legacy, null)
  assert.equal(a.tags.length, 3)
  assert.deepEqual(a.tags[0], { kind: 'aruco', dict: DEFAULT_DICT, id: 17, sizeM: 0.06, pose: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 } })
  assert.deepEqual(a.tags[1], { kind: 'aruco', dict: 'ARUCO', id: 3, sizeM: 0.1, pose: { x: 0.5, y: 0, z: 0, rx: 0, ry: 90, rz: 0 } })
  assert.equal(a.tags[2].kind, 'image')
  assert.equal(a.tags[2].pose.z, 1)
})

test('an anchor list wins over a legacy marker; an empty list is no anchor', () => {
  const o = { state: { marker: { image: 'https://h/p.jpg', widthM: 0.4 }, anchor: { tags: [{ kind: 'aruco', id: 1, sizeM: 0.05 }] } } }
  assert.equal(anchorOf(o).tags[0].kind, 'aruco')
  assert.equal(anchorOf({ state: { anchor: { tags: [] } } }), null)
})

test('filters and keys', () => {
  const o = { state: { anchor: { tags: [{ kind: 'aruco', id: 7, sizeM: 0.06 }, { kind: 'image', image: 'https://h/a.jpg', sizeM: 0.3 }, { kind: 'aruco', id: 12, sizeM: 0.06 }] } } }
  assert.deepEqual(arucoTagsOf(o).map(t => t.id), [7, 12])
  assert.equal(imageTagsOf(o).length, 1)
  assert.equal(arucoKey(arucoTagsOf(o)[0]), `${DEFAULT_DICT}:7`)
  assert.deepEqual(arucoTagsOf({}), [])
})

test('normalizePose tolerates garbage', () => {
  assert.deepEqual(normalizePose(undefined), { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 })
  assert.deepEqual(normalizePose({ x: '1.5', y: 'nein', rz: NaN }), { x: 1.5, y: 0, z: 0, rx: 0, ry: 0, rz: 0 })
})
