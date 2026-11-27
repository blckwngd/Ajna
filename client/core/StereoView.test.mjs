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
  Matrix: {
    PerspectiveFovRHToRef: (fov, aspect, near, far, out) => calls.push(['rh', +fov.toFixed(4), +aspect.toFixed(4), near, far, out]),
    PerspectiveFovLHToRef: (fov, aspect, near, far, out) => calls.push(['lh', +fov.toFixed(4), +aspect.toFixed(4), near, far, out]),
  },
}
const mkRig = (name) => ({
  name, parent: null, minZ: 0.1, maxZ: 100, ignoreCameraMaxZ: false, _projectionMatrix: 'P-' + name,
  _cameraRigParams: { vrMetrics: { aspectRatioFov: 1.1, aspectRatio: 0.8 }, vrWorkMatrix: { multiplyToRef: (h, out) => calls.push(['mul', h, out]) }, vrHMatrix: 'H-' + name },
  getEngine: () => ({ isNDCHalfZRange: false, getRenderWidth: () => 900, getRenderHeight: () => 408 }),
})
const mkObservable = () => { const fns = new Set(); return { add(fn) { fns.add(fn); return fn }, remove(fn) { fns.delete(fn) }, fire() { for (const f of fns) f() }, get size() { return fns.size } } }
const mkCamera = (rightHanded = true) => ({
  name: 'player', fov: 1.0, cameraRigMode: 0, _setRigMode: null, _rigCameras: [], parent: { name: 'go_player' },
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
    appendChild(c) { c.remove(); c.parentNode = el; el.children.push(c); return c },
    insertBefore(c, ref) { c.remove(); c.parentNode = el; const i = ref ? el.children.indexOf(ref) : -1; i < 0 ? el.children.push(c) : el.children.splice(i, 0, c); return c },
    get nextSibling() { const k = el.parentNode?.children || []; return k[k.indexOf(el) + 1] || null },
    removeEventListener(t, fn) { el.listeners[t] = (el.listeners[t] || []).filter(f => f !== fn) },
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
  const container = mkEl('section'); container.clientWidth = 900; container.clientHeight = 408
  const video = mkEl('video'); video.style.cssText = 'position: absolute; width: 100%; height: 100%; object-fit: cover;'
  video.style.zIndex = '0'; video.srcObject = 'the-stream'; video.videoWidth = 1920; video.videoHeight = 1080
  const canvas = mkEl('canvas')
  container.appendChild(video); container.appendChild(canvas)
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

test('eye projections: the scene\'s handedness, the camera\'s fov zoomed out by eyeScale, the half\'s aspect, then the lens shift', async () => {
  calls.length = 0
  const cam = mkCamera(true)
  const sv = new StereoView({ B, getCamera: () => cam, doc: mkDoc(), native: noNative, eyeScale: 0.5 })
  await sv.enter()
  const [L, R] = cam._rigCameras
  assert.equal(typeof L.getProjectionMatrix, 'function')
  assert.equal(L.getProjectionMatrix(), 'P-L')
  assert.equal(R.getProjectionMatrix(), 'P-R')
  const rh = calls.filter(c => c[0] === 'rh')
  assert.equal(rh.length, 2)
  // fov 1.0 at eyeScale 0.5: tan(0.5)/0.5 → 2·atan(1.0926) = 1.6592; aspect (900/2)/408
  assert.deepEqual(rh[0].slice(1, 5), [1.6592, 1.1029, 0.1, 100])
  assert.equal(+sv.eyeFov(cam).toFixed(4), 1.6592)
  assert.deepEqual(calls.filter(c => c[0] === 'mul').map(c => c[1]), ['H-L', 'H-R'])
  sv.exit()

  calls.length = 0
  const lh = mkCamera(false)
  const sv2 = new StereoView({ B, getCamera: () => lh, doc: mkDoc(), native: noNative })
  await sv2.enter()
  lh._rigCameras[0].getProjectionMatrix()
  assert.equal(calls.filter(c => c[0] === 'lh').length, 1, 'left-handed scene: left-handed projection')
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

test('the passthrough is shown once per eye, each copy centred on its lens centre at the flat view\'s size × eyeScale; put back on exit', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough()
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, native: noNative, eyeScale: 0.5 })
  await sv.enter()
  const wraps = pt.container.children.filter(c => /stereo-eye-video/.test(c.className))
  assert.equal(wraps.length, 2, 'one clipping box per eye')
  assert.deepEqual(wraps.map(w => w.style.left), ['0', '50%'])
  assert.equal(pt.container.children.indexOf(wraps[1]), pt.container.children.indexOf(pt.canvas) - 1, 'the boxes sit before the canvas')
  assert.equal(wraps[0].children[0], pt.video, 'the video moved into the left box')
  const right = wraps[1].children[0]
  assert.equal(right.tag, 'video'); assert.equal(right.srcObject, 'the-stream')
  // 1920×1080 in 900×408: cover scale 0.46875, × 0.5 → 450 × 253.1; lens centre 0.576 of the 450 px half
  assert.equal(pt.video.style.width, '450.0px'); assert.equal(pt.video.style.height, '253.1px')
  assert.equal(pt.video.style.left, '34.2px', 'left eye: centre at 0.576 × 450 = 259.2 → left edge 34.2')
  assert.equal(right.style.left, '-34.2px', 'right eye: centre at 0.424 × 450')
  assert.equal(pt.video.style.top, '77.4px'); assert.equal(pt.video.style.objectFit, 'fill')
  sv.exit()
  assert.equal(pt.video.parentNode, pt.container, 'video back in its container')
  assert.equal(pt.container.children.indexOf(pt.video), pt.container.children.indexOf(pt.canvas) - 1, 'before the canvas again')
  assert.equal(pt.video.style.cssText, 'position: absolute; width: 100%; height: 100%; object-fit: cover;')
  assert.equal(pt.container.children.filter(c => /stereo-eye-video/.test(c.className)).length, 0)
  assert.equal(right.srcObject, null)
})

test('eyeScale "fill" (default): the copy fills the half\'s height, the sides are cropped, the eye fov follows', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough()
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, native: noNative })
  await sv.enter()
  // 1920×1080 in 900×408: cover 0.46875, fill factor (408/1080)/0.46875 = 0.8059 → 725.3 × 408
  assert.equal(pt.video.style.width, '725.3px'); assert.equal(pt.video.style.height, '408.0px'); assert.equal(pt.video.style.top, '0.0px')
  assert.equal(pt.video.style.left, '-103.5px', 'centre at 0.576 × 450 = 259.2')
  const right = pt.container.children.filter(c => /stereo-eye-video/.test(c.className))[1].children[0]
  assert.equal(right.style.left, '-171.9px', 'centre at 0.424 × 450 = 190.8')
  assert.equal(+sv.eyeFov(cam).toFixed(4), 1.1914, 'tan(0.5)/0.8059 → 2·atan(0.6779)')
  sv.exit()
})

test('the split renders at native resolution and puts the engine\'s scaling back', async () => {
  const engine = { level: 1.25, getHardwareScalingLevel() { return this.level }, setHardwareScalingLevel(l) { this.level = l }, resized: 0, resize() { this.resized++ } }
  const cam = mkCamera(); cam.getEngine = () => engine
  globalThis.devicePixelRatio = 3
  const sv = new StereoView({ B, getCamera: () => cam, doc: mkDoc(), native: noNative })
  await sv.enter()
  assert.equal(+engine.level.toFixed(4), 0.3333); assert.equal(engine.resized, 1)
  sv.exit()
  assert.equal(engine.level, 1.25); assert.equal(engine.resized, 2)
  delete globalThis.devicePixelRatio
})

test('with SLAM the camera image is the engine canvas: its captureStream in two videos, the canvas stays; on exit the stream stops', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const container = mkEl('section'); container.clientWidth = 900; container.clientHeight = 408
  const canvas = mkEl('canvas'); canvas.style.zIndex = '0'
  let stopped = 0
  const stream = { id: 'cap', getTracks: () => [{ stop() { stopped++ } }] }
  canvas.captureStream = () => stream
  const appCanvas = mkEl('canvas')
  container.appendChild(canvas); container.appendChild(appCanvas)
  const slam = { active: true, canvas }
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: { enabled: false, video: null }, slam, native: noNative })
  await sv.enter()
  const wraps = container.children.filter(c => /stereo-eye-video/.test(c.className))
  assert.equal(wraps.length, 2)
  assert.equal(container.children.indexOf(canvas), 0, 'the engine canvas stays where it was')
  assert.deepEqual(wraps.map(w => w.children[0].srcObject), [stream, stream], 'both eyes show the captured stream')
  assert.deepEqual(wraps.map(w => w.children[0].tag), ['video', 'video'])
  // No metadata yet (videoWidth 0): nothing laid out, no throw; once known, the layout follows.
  wraps[0].children[0].videoWidth = 2700; wraps[0].children[0].videoHeight = 1224
  for (const fn of wraps[0].children[0].listeners.loadedmetadata) fn()
  assert.equal(wraps[0].children[0].style.height, '408.0px', 'fill: the half\'s height')
  assert.equal(wraps[0].children[0].style.width, '900.0px')
  sv.exit()
  assert.equal(stopped, 1, 'capture stopped')
  assert.equal(container.children.filter(c => /stereo-eye-video/.test(c.className)).length, 0)
  assert.equal(container.children.indexOf(canvas), 0)
})

test('the source check swaps the split when SLAM takes over from the passthrough', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough()
  const canvas = mkEl('canvas'); canvas.captureStream = () => ({ id: 'cap', getTracks: () => [] })
  pt.container.insertBefore(canvas, pt.video)
  const slam = { active: false, canvas }
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, slam, native: noNative })
  await sv.enter()
  assert.equal(sv._split.kind, 'video')
  pt.enabled = false; slam.active = true
  sv._checkSource()
  assert.equal(sv._split.kind, 'canvas')
  assert.equal(pt.video.parentNode, pt.container, 'the passthrough video went back')
  sv._checkSource()
  assert.equal(sv._split.kind, 'canvas', 'unchanged source: nothing re-split')
  sv.exit()
})

test('passthrough off → no second video', async () => {
  const doc = mkDoc(), cam = mkCamera()
  const pt = mkPassthrough(false)
  const sv = new StereoView({ B, getCamera: () => cam, doc, passthrough: pt, native: noNative })
  await sv.enter()
  assert.equal(pt.video.parentNode, pt.container)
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
