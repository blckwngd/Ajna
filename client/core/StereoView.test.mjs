// Tests for StereoView.js — the app's own Cardboard split on the player camera.
// Babylon and the DOM are stand-ins: what matters is which rig mode the camera
// gets, that a right-handed scene gets right-handed eye projections, that the
// passthrough is doubled, that the native plugin is preferred for landscape,
// and that one tap puts it all back.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StereoView, nativeFacade } from './StereoView.js'

const calls = []
const B = {
  Camera: { RIG_MODE_NONE: 0, RIG_MODE_VR: 20 },
  VRCameraMetrics: { GetDefault: () => ({ compensateDistortion: false, interpupillaryDistance: 0.064 }) },
  _SetVrRigMode: (cam, p) => calls.push(['vr', cam.name, p.vrCameraMetrics]),
  Matrix: { PerspectiveFovRHToRef: (fov, aspect, near, far, out) => calls.push(['rh', fov, aspect, near, far, out]) },
}
const mkRig = (name) => ({
  name, parent: null, minZ: 0.1, maxZ: 100, ignoreCameraMaxZ: false, _projectionMatrix: 'P-' + name,
  _cameraRigParams: { vrMetrics: { aspectRatioFov: 1.1, aspectRatio: 0.8 }, vrWorkMatrix: { multiplyToRef: (h, out) => calls.push(['mul', h, out]) }, vrHMatrix: 'H-' + name },
  getEngine: () => ({ isNDCHalfZRange: false }),
})
const mkObservable = () => { const fns = new Set(); return { add(fn) { fns.add(fn); return fn }, remove(fn) { fns.delete(fn) }, fire() { for (const f of fns) f() }, get size() { return fns.size } } }
const mkCamera = (rightHanded = true) => ({
  name: 'player', cameraRigMode: 0, _setRigMode: null, _rigCameras: [], parent: { name: 'go_player' },
  onAfterCheckInputsObservable: mkObservable(),
  getScene: () => ({ useRightHandedSystem: rightHanded }),
  setCameraRigMode(mode, p) {
    this.cameraRigMode = mode
    this._rigCameras = mode === 0 ? [] : [mkRig('L'), mkRig('R')]
    if (mode !== 0) this._setRigMode?.(p)
  },
})
const mkEl = (tag) => {
  const el = {
    tag, style: {}, attrs: {}, listeners: {}, children: [], parentNode: null, nextSibling: null,
    classes: new Set(), textContent: '', className: '',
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
const mkPassthrough = (enabled = true) => {
  const container = mkEl('section')
  const video = mkEl('video'); video.style.width = '100%'; video.style.zIndex = '0'; video.srcObject = 'the-stream'
  const canvas = mkEl('canvas')
  container.appendChild(video); container.appendChild(canvas)
  video.nextSibling = canvas
  return { enabled, video, container, canvas }
}
const noNative = async () => null

test('the split puts the VR rig with lens correction on the player camera and takes it off again', async () => {
  calls.length = 0
  const doc = mkDoc(), cam = mkCamera()
  let entered = 0, exited = 0
  const hud = { on: 0, activate() { this.on++ }, deactivate() { this.on-- } }
  const sv = new StereoView({ B, getCamera: () => cam, doc, hud, native: noNative, onEnter: () => entered++, onExit: () => exited++ })
  assert.equal(await sv.enter(), true)
  assert.ok(sv.active)
  assert.equal(cam.cameraRigMode, 20)
  assert.equal(calls.filter(c => c[0] === 'vr').length, 1)
  assert.equal(calls.find(c => c[0] === 'vr')[2].compensateDistortion, false, 'no pre-distortion: the scene lies on the flat video')
  assert.ok(doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.fullscreenElement, doc.documentElement, 'no plugin → web fullscreen')
  assert.equal(entered, 1)
  assert.equal(hud.on, 1, 'HUD activated')
  assert.equal(await sv.enter(), true, 'a second enter is a no-op')
  assert.equal(calls.filter(c => c[0] === 'vr').length, 1)

  sv.exit()
  assert.ok(!sv.active)
  assert.equal(cam.cameraRigMode, 0)
  assert.ok(!doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.fullscreenElement, null)
  assert.equal(exited, 1)
  assert.equal(hud.on, 0, 'HUD deactivated')
  sv.exit()
  assert.equal(exited, 1, 'exit without split does nothing')
})

test('a right-handed scene gets right-handed eye projections; a left-handed one keeps Babylon\'s', async () => {
  calls.length = 0
  const cam = mkCamera(true)
  const sv = new StereoView({ B, getCamera: () => cam, doc: mkDoc(), native: noNative })
  await sv.enter()
  const [L, R] = cam._rigCameras
  assert.equal(typeof L.getProjectionMatrix, 'function')
  assert.equal(L.getProjectionMatrix(), 'P-L')
  assert.equal(R.getProjectionMatrix(), 'P-R')
  const rh = calls.filter(c => c[0] === 'rh')
  assert.equal(rh.length, 2)
  assert.deepEqual(rh[0].slice(1, 5), [1.1, 0.8, 0.1, 100])
  assert.deepEqual(calls.filter(c => c[0] === 'mul').map(c => c[1]), ['H-L', 'H-R'])
  sv.exit()

  const lh = mkCamera(false)
  const sv2 = new StereoView({ B, getCamera: () => lh, doc: mkDoc(), native: noNative })
  await sv2.enter()
  assert.equal(lh._rigCameras[0].getProjectionMatrix, undefined, 'left-handed: untouched')
  sv2.exit()
})

test('the eyes hang under the player node like the camera, also after a re-hang; the hook goes on exit', async () => {
  const cam = mkCamera()
  const sv = new StereoView({ B, getCamera: () => cam, doc: mkDoc(), native: noNative })
  await sv.enter()
  assert.equal(cam._rigCameras[0].parent, cam.parent)
  assert.equal(cam._rigCameras[1].parent, cam.parent)
  const other = { name: 'go_marker' }
  cam.parent = other
  cam.onAfterCheckInputsObservable.fire()
  assert.equal(cam._rigCameras[0].parent, other, 'follows a re-hang per frame')
  assert.equal(cam.onAfterCheckInputsObservable.size, 1)
  sv.exit()
  assert.equal(cam.onAfterCheckInputsObservable.size, 0, 'observer removed')
})

test('in the app the Stereo plugin turns the screen; the web calls stay out of it', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const plugin = { entered: 0, exited: 0, async enter() { this.entered++ }, async exit() { this.exited++ } }
  const sv = new StereoView({ B, getCamera: () => cam, doc, native: async () => plugin })
  await sv.enter()
  assert.equal(plugin.entered, 1)
  assert.equal(doc.fullscreenElement, null, 'no web fullscreen when the plugin did it')
  sv.exit()
  assert.equal(plugin.exited, 1)
  // A plugin that throws → the web fallback.
  const doc2 = mkDoc()
  const sv2 = new StereoView({ B, getCamera: () => mkCamera(), doc: doc2, native: async () => ({ async enter() { throw new Error('nope') }, async exit() {} }) })
  await sv2.enter()
  assert.equal(doc2.fullscreenElement, doc2.documentElement)
  sv2.exit()
})

test('back in view, the plugin is asked for landscape again; not after exit', async () => {
  const doc = mkDoc()
  const listeners = {}
  doc.visibilityState = 'visible'
  doc.addEventListener = (t, fn) => { (listeners[t] ||= []).push(fn) }
  doc.removeEventListener = (t, fn) => { listeners[t] = (listeners[t] || []).filter(f => f !== fn) }
  const plugin = { entered: 0, exited: 0, async enter() { this.entered++ }, async exit() { this.exited++ } }
  const sv = new StereoView({ B, getCamera: () => mkCamera(), doc, native: async () => plugin })
  await sv.enter()
  assert.equal(plugin.entered, 1)
  doc.visibilityState = 'hidden'; for (const fn of listeners.visibilitychange) fn()
  assert.equal(plugin.entered, 1, 'hidden: nothing')
  doc.visibilityState = 'visible'; for (const fn of listeners.visibilitychange) fn()
  assert.equal(plugin.entered, 2, 'visible again: asked again')
  sv.exit()
  assert.equal(listeners.visibilitychange.length, 0, 'listener removed')
  assert.equal(plugin.exited, 1)
})

test('the facade keeps a thenable plugin proxy out of promise resolution', async () => {
  // A Capacitor proxy answers every property, `then` included, with a method
  // that rejects — awaiting it directly never settles.
  const calls = []
  const proxy = new Proxy({}, { get: (_, name) => (...a) => { calls.push(String(name)); return name === 'then' ? Promise.reject(new Error(`Stereo.${String(name)}() is not implemented`)) : Promise.resolve() } })
  const f = await (async () => nativeFacade(proxy))()
  assert.equal(f.then, undefined, 'not thenable')
  assert.ok(!calls.includes('then'), 'then never reached the plugin')
  await f.enter(); await f.exit()
  assert.deepEqual(calls, ['enter', 'exit'])
})

test('without a camera nothing happens', async () => {
  const doc = mkDoc()
  const sv = new StereoView({ B, getCamera: () => null, doc, native: noNative })
  assert.equal(await sv.enter(), false)
  assert.ok(!sv.active)
  assert.ok(!doc.documentElement.classes.has('stereo-on'))
  assert.equal(doc.body.children.length, 0)
})

test('the passthrough is doubled: left half stays, a right eye shows the same stream, both gone on exit', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough()
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, native: noNative })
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
  const pt = mkPassthrough(false)
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, native: noNative })
  await sv.enter()
  assert.equal(pt.video.style.width, '100%')
  assert.equal(pt.container.children.length, 2)
  sv.exit()
})

test('one tap on the overlay ends the split; toggle flips', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const sv = new StereoView({ B, getCamera: () => cam, doc, native: noNative })
  assert.equal(await sv.toggle(), true)
  const overlay = doc.body.children.find(c => c.className === 'stereo-exit')
  assert.ok(overlay, 'overlay present')
  assert.equal(overlay.children.length, 2, 'the hint once per eye')
  assert.match(overlay.children[0].textContent, /beendet/)
  overlay.click()
  assert.ok(!sv.active)
  assert.equal(doc.body.children.length, 0, 'overlay removed')
  assert.equal(await sv.toggle(), true)
  assert.equal(await sv.toggle(), false)
})
