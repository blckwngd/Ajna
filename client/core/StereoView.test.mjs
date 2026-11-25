// Tests for StereoView.js — the app's own Cardboard split on the player camera.
// Babylon and the DOM are stand-ins: what matters is which rig mode the camera
// gets, that the passthrough is doubled, and that one tap puts it all back.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StereoView } from './StereoView.js'

const calls = []
const B = {
  Camera: { RIG_MODE_NONE: 0, RIG_MODE_VR: 20 },
  VRCameraMetrics: { GetDefault: () => ({ compensateDistortion: false, interpupillaryDistance: 0.064 }) },
  _SetVrRigMode: (cam, p) => calls.push(['vr', cam.name, p.vrCameraMetrics]),
}
const mkCamera = () => ({
  name: 'player', cameraRigMode: 0, _setRigMode: null,
  setCameraRigMode(mode, p) { this.cameraRigMode = mode; if (mode !== 0) this._setRigMode?.(p) },
})
const mkEl = (tag) => {
  const el = {
    tag, style: {}, attrs: {}, listeners: {}, children: [], parentNode: null, nextSibling: null,
    classes: new Set(), textContent: '',
    classList: { add: (c) => el.classes.add(c), remove: (c) => el.classes.delete(c), contains: (c) => el.classes.has(c) },
    setAttribute(k, v) { el.attrs[k] = v },
    addEventListener(t, fn) { (el.listeners[t] ||= []).push(fn) },
    appendChild(c) { c.parentNode = el; el.children.push(c); return c },
    insertBefore(c, ref) { c.parentNode = el; const i = ref ? el.children.indexOf(ref) : -1; i < 0 ? el.children.push(c) : el.children.splice(i, 0, c); return c },
    remove() { if (el.parentNode) { const k = el.parentNode.children; k.splice(k.indexOf(el), 1); el.parentNode = null } },
    click() { for (const fn of el.listeners.click || []) fn() },
  }
  return el
}
const mkDoc = () => {
  const doc = { documentElement: mkEl('html'), body: mkEl('body'), fullscreenElement: null, createElement: (t) => mkEl(t) }
  doc.documentElement.requestFullscreen = async () => { doc.fullscreenElement = doc.documentElement }
  doc.exitFullscreen = async () => { doc.fullscreenElement = null }
  return doc
}
const mkPassthrough = (doc, enabled = true) => {
  const container = mkEl('section')
  const video = mkEl('video'); video.style.width = '100%'; video.style.zIndex = '0'; video.srcObject = 'the-stream'
  const canvas = mkEl('canvas')
  container.appendChild(video); container.appendChild(canvas)
  video.nextSibling = canvas
  return { enabled, video, container, canvas }
}

test('the split puts the VR rig with lens correction on the player camera and takes it off again', async () => {
  calls.length = 0
  const doc = mkDoc(), cam = mkCamera()
  let entered = 0, exited = 0
  const sv = new StereoView({ B, getCamera: () => cam, doc, onEnter: () => entered++, onExit: () => exited++ })
  assert.equal(await sv.enter(), true)
  assert.ok(sv.active)
  assert.equal(cam.cameraRigMode, 20)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2].compensateDistortion, true)
  assert.ok(doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.fullscreenElement, doc.documentElement)
  assert.equal(entered, 1)
  assert.equal(await sv.enter(), true, 'a second enter is a no-op')
  assert.equal(calls.length, 1)

  sv.exit()
  assert.ok(!sv.active)
  assert.equal(cam.cameraRigMode, 0)
  assert.ok(!doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.fullscreenElement, null)
  assert.equal(exited, 1)
  sv.exit()
  assert.equal(exited, 1, 'exit without split does nothing')
})

test('without a camera nothing happens', async () => {
  const doc = mkDoc()
  const sv = new StereoView({ B, getCamera: () => null, doc })
  assert.equal(await sv.enter(), false)
  assert.ok(!sv.active)
  assert.ok(!doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.body.children.length, 0)
})

test('the passthrough is doubled: left half stays, a right eye shows the same stream, both gone on exit', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough(doc)
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt })
  await sv.enter()
  assert.equal(pt.video.style.width, '50%')
  const right = pt.container.children.find(c => c.tag === 'video' && c !== pt.video)
  assert.ok(right, 'right eye video exists')
  assert.equal(right.srcObject, 'the-stream')
  assert.equal(right.style.left, '50%'); assert.equal(right.style.width, '50%')
  assert.equal(pt.container.children.indexOf(right), 1, 'right eye sits between video and canvas')
  sv.exit()
  assert.equal(pt.video.style.width, '100%')
  assert.ok(!pt.container.children.includes(right))
})

test('passthrough off → no second video', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough(doc, false)
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt })
  await sv.enter()
  assert.equal(pt.video.style.width, '100%')
  assert.equal(pt.container.children.length, 2)
  sv.exit()
})

test('one tap on the overlay ends the split; toggle flips', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const sv = new StereoView({ B, getCamera: () => cam, doc })
  assert.equal(await sv.toggle(), true)
  const overlay = doc.body.children.find(c => c.className === 'stereo-exit')
  assert.ok(overlay, 'overlay present')
  assert.match(overlay.textContent, /beendet/)
  overlay.click()
  assert.ok(!sv.active)
  assert.equal(doc.body.children.length, 0, 'overlay removed')
  assert.equal(await sv.toggle(), true)
  assert.equal(await sv.toggle(), false)
})
