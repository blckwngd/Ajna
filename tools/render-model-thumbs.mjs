#!/usr/bin/env node
// Renders every model in client/models to a small transparent picture for the
// object card (client/core/ObjectCard.js):
//
//   client/models/quaternius_men/Punk.gltf → client/models/thumbs/quaternius_men/Punk.webp
//
// Run after adding a model:  npm run models:thumbs [-- --all]
// Without --all only missing pictures are made. Needs Playwright and an
// installed Edge or Chrome; the app itself never renders these.

import { createServer } from 'node:http'
import { existsSync, createReadStream, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import webpack from 'webpack'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MODELS = join(ROOT, 'client', 'models')
const SIZE = 420        // longest edge in pixels
// Models that look the other way (see MODEL_YAW in client/engine/GameObject.js).
const BACKWARDS = new Set(['Soldier.glb'])
const TURNED = { 'Slime.glb': 2.3 }   // shows its face only from further round

const all = process.argv.includes('--all')
const thumbOf = (m) => join(MODELS, 'thumbs', m.replace(/\.(glb|gltf)$/i, '.webp'))
const models = readdirSync(MODELS, { recursive: true }).map(f => String(f).replaceAll('\\', '/'))
  .filter(f => /\.(glb|gltf)$/i.test(f)).filter(f => all || !existsSync(thumbOf(f)))
if (!models.length) { console.log('Alle Bilder vorhanden.'); process.exit(0) }

// The same engine and loader as the app, bundled for this one page.
const temp = mkdtempSync(join(tmpdir(), 'ajna-thumbs-'))
writeFileSync(join(temp, 'entry.js'), "import * as BABYLON from '@babylonjs/core'; import '@babylonjs/loaders'; window.BABYLON = BABYLON")
await new Promise((done, fail) => webpack({
  mode: 'development', devtool: false, entry: join(temp, 'entry.js'), output: { path: temp, filename: 'babylon.js' },
  resolve: { modules: [join(ROOT, 'node_modules')] }, optimization: { splitChunks: false },
  plugins: [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
}).run((err, stats) => err || stats.hasErrors() ? fail(err || new Error(stats.toString('errors-only'))) : done()))
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0])
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<canvas id="c" width="1024" height="1024"></canvas><script src="/babylon.js"></script>') }
  const file = path === '/babylon.js' ? join(temp, 'babylon.js') : path.startsWith('/models/') && !path.includes('..') ? join(MODELS, path.slice(8)) : null
  if (!file || !existsSync(file)) { res.writeHead(404); return res.end() }
  res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' })
  createReadStream(file).pipe(res)
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}/`

/** Runs in the page. */
async function render({ url, backwards, turn, size }) {
  const canvas = document.getElementById('c')
  const engine = window._engine ||= new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, premultipliedAlpha: false })
  const scene = new BABYLON.Scene(engine)
  scene.clearColor = new BABYLON.Color4(0, 0, 0, 0)
  const cut = url.lastIndexOf('/') + 1
  const { meshes, animationGroups } = await BABYLON.SceneLoader.ImportMeshAsync('', url.slice(0, cut), url.slice(cut), scene)
  // A figure stands at ease instead of in its T-pose; birds keep their wings out.
  animationGroups.forEach(g => g.stop())
  const named = (re) => animationGroups.find(g => re.test(g.name))
  const pose = named(/(^|[|_])(idle|idol|survey)$/i) || named(/idle/i) || named(/walk|fly/i) || animationGroups[0]
  if (pose) { pose.start(false); pose.goToFrame(pose.from + (pose.to - pose.from) * 0.2); pose.pause() }
  // Metal without surroundings to mirror is black.
  for (const m of scene.materials) if (m.metallic > 0.2) m.metallic = 0.2
  // Models without any texture are tinted per object in the app. They come out
  // light grey with dark eyes here, the card multiplies the colour over them.
  if (!scene.materials.some(m => m.getActiveTextures?.().length)) for (const m of scene.materials) {
    if (m.albedoColor) m.albedoColor = /eye/i.test(m.name) ? new BABYLON.Color3(0.02, 0.02, 0.02) : new BABYLON.Color3(0.5, 0.5, 0.5)
  }
  const sky = new BABYLON.HemisphericLight('sky', new BABYLON.Vector3(0, 1, 0), scene)
  sky.intensity = 1.1; sky.groundColor = new BABYLON.Color3(0.45, 0.45, 0.5)
  const sun = new BABYLON.DirectionalLight('sun', new BABYLON.Vector3(-0.5, -0.8, -1), scene)
  sun.intensity = 2.2
  const camera = new BABYLON.ArcRotateCamera('cam', Math.PI / 2 - 0.5 + turn + (backwards ? Math.PI : 0), 1.32, 10, BABYLON.Vector3.Zero(), scene)
  if (backwards) sun.direction.z = 1
  camera.fov = 0.5
  await scene.whenReadyAsync()
  scene.render()
  let min = new BABYLON.Vector3(1e9, 1e9, 1e9), max = min.scale(-1)
  for (const m of meshes) {
    if (!m.getTotalVertices?.()) continue
    m.computeWorldMatrix(true); m.refreshBoundingInfo({ applySkeleton: true, applyMorph: true })
    min = BABYLON.Vector3.Minimize(min, m.getBoundingInfo().boundingBox.minimumWorld)
    max = BABYLON.Vector3.Maximize(max, m.getBoundingInfo().boundingBox.maximumWorld)
  }
  const radius = max.subtract(min).length() / 2
  camera.setTarget(min.add(max).scale(0.5)); camera.alpha = Math.PI / 2 - 0.5 + turn + (backwards ? Math.PI : 0); camera.beta = 1.32
  camera.radius = radius / Math.sin(camera.fov / 2) * 1.05
  camera.minZ = radius / 100; camera.maxZ = radius * 20
  for (let i = 0; i < 3; i++) scene.render()

  // Trim to what is visible, then scale to the final size.
  const full = document.createElement('canvas'); full.width = canvas.width; full.height = canvas.height
  const fx = full.getContext('2d', { willReadFrequently: true }); fx.drawImage(canvas, 0, 0)
  const px = fx.getImageData(0, 0, full.width, full.height).data
  let l = full.width, t = full.height, r = -1, b = -1
  for (let y = 0; y < full.height; y++) for (let x = 0; x < full.width; x++) if (px[(y * full.width + x) * 4 + 3] > 12) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y) }
  scene.dispose()
  if (r < 0) throw new Error('empty picture')
  const w = r - l + 1, h = b - t + 1, k = size / Math.max(w, h)
  const out = document.createElement('canvas'); out.width = Math.round(w * k); out.height = Math.round(h * k)
  const ox = out.getContext('2d'); ox.imageSmoothingQuality = 'high'; ox.drawImage(full, l, t, w, h, 0, 0, out.width, out.height)
  return { data: out.toDataURL('image/webp', 0.86), pose: pose?.name || '-' }
}

let browser
for (const channel of ['msedge', 'chrome', undefined]) { try { browser = await chromium.launch({ channel }); break } catch { /* next one */ } }
let failed = browser ? 0 : 1
if (!browser) console.error('Kein Browser gefunden (Edge, Chrome oder `npx playwright install chromium`).')
else {
  const queue = [...models]
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    const page = await browser.newPage(); await page.goto(base)
    for (let m = queue.shift(); m; m = queue.shift()) {
      try {
        const { data, pose } = await page.evaluate(render, { url: `/models/${m}`, backwards: BACKWARDS.has(m), turn: TURNED[m] || 0, size: SIZE })
        const bytes = Buffer.from(data.split(',')[1], 'base64')
        mkdirSync(dirname(thumbOf(m)), { recursive: true }); writeFileSync(thumbOf(m), bytes)
        console.log(`${m}  ${(bytes.length / 1024).toFixed(0)} KB  (${pose})`)
      } catch (err) { failed++; console.error(`✗ ${m}: ${err.message.split('\n')[0]}`) }
    }
  }))
  await browser.close()
}
server.close()
rmSync(temp, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
