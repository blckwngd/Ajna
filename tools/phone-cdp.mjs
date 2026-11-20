#!/usr/bin/env node
// phone-cdp.mjs — in die laufende Android-App hineinsehen, ohne Kopieren am Gerät.
// Spricht das Chrome-DevTools-Protokoll mit dem WebView der App über adb.
//
//   node tools/phone-cdp.mjs setup                  adb reverse (8443→443, 8080→80) + DevTools-Socket weiterleiten
//   node tools/phone-cdp.mjs eval "<js-Ausdruck>"   im Seitenkontext auswerten, Ergebnis als JSON
//   node tools/phone-cdp.mjs console <Sekunden>     Konsole + Browser-Log mitschneiden
//   node tools/phone-cdp.mjs net <Sekunden>         Netzanfragen und -fehler zählen
//   node tools/phone-cdp.mjs perf <Sekunden>        Bildzeiten (p50/p90/max) und Engine-fps
//
// Beispiele:
//   node tools/phone-cdp.mjs eval "arucoTracking.stats()"
//   node tools/phone-cdp.mjs eval "({ marker: localStorage.getItem('ajna.track.marker'), slam: localStorage.getItem('ajna.track.slam') })"
//
// Voraussetzungen: Telefon per USB, USB-Debugging an, Debug-Build der App
// (WebView-Debugging ist dort an), adb im Android-SDK (platform-tools).
// Die Telefonseite läuft dann unter https://localhost:8443 (443 selbst darf
// Android nicht binden). Nach Ab- und Anstecken `setup` wiederholen.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const PORT = 9333
const [mode, ...rest] = process.argv.slice(2)

function findAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb'
  const cands = []
  if (process.env.ANDROID_HOME) cands.push(join(process.env.ANDROID_HOME, 'platform-tools', exe))
  if (process.env.LOCALAPPDATA) cands.push(join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', exe))
  cands.push(join(homedir(), 'Android', 'Sdk', 'platform-tools', exe), join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', exe))
  return cands.find(existsSync) || 'adb'
}
const adb = (...args) => spawnSync(findAdb(), args, { encoding: 'utf8' })

if (!mode || mode === '-h' || mode === '--help') {
  console.log('Modi: setup | eval <ausdruck> | console <s> | net <s> | perf <s>')
  process.exit(0)
}

if (mode === 'setup') {
  const devs = adb('devices').stdout.split('\n').slice(1).filter(l => /\tdevice$/.test(l.trim()))
  if (!devs.length) { console.error('✗ kein Gerät per adb erreichbar (USB-Debugging? Freigabe am Telefon?)'); process.exit(1) }
  console.log('Gerät:', devs[0].trim())
  adb('reverse', 'tcp:8443', 'tcp:443'); adb('reverse', 'tcp:8080', 'tcp:80')
  console.log('reverse:', adb('reverse', '--list').stdout.trim() || '—')
  const sockets = [...new Set((adb('shell', 'cat /proc/net/unix').stdout.match(/@webview_devtools_remote_\d+/g) || []))]
  if (!sockets.length) { console.error('✗ kein WebView-DevTools-Socket — App läuft? Debug-Build?'); process.exit(1) }
  const sock = sockets[0].slice(1)
  adb('forward', `tcp:${PORT}`, `localabstract:${sock}`)
  console.log(`DevTools: ${sock} → http://127.0.0.1:${PORT}/json`)
  process.exit(0)
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json().catch(() => null)
const page = list?.find(p => p.type === 'page')
if (!page) { console.error(`✗ keine Seite unter http://127.0.0.1:${PORT}/json — zuerst: node tools/phone-cdp.mjs setup`); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0; const pending = new Map(); const events = []
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) })
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) }
  else if (m.method) events.push(m)
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: `(async () => { const v = (${expr}); return JSON.stringify(await v, null, 1) })()`, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) return 'FEHLER: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
const wait = (s) => new Promise(r => setTimeout(r, (parseFloat(s) || 5) * 1000))

if (mode === 'eval') {
  console.log(await evaluate(rest.join(' ')))
} else if (mode === 'console') {
  await send('Runtime.enable'); await send('Log.enable')
  await wait(rest[0])
  for (const ev of events) {
    if (ev.method === 'Runtime.consoleAPICalled') console.log(`[${ev.params.type}]`, ev.params.args.map(a => a.value ?? a.description ?? '').join(' '))
    else if (ev.method === 'Log.entryAdded') console.log(`[log:${ev.params.entry.level}]`, ev.params.entry.text)
  }
  console.log(`(${events.length} Ereignisse)`)
} else if (mode === 'net') {
  await send('Network.enable')
  await wait(rest[0])
  const seen = new Map()
  for (const ev of events) {
    let k = null
    if (ev.method === 'Network.responseReceived') k = `${ev.params.response.status} ${ev.params.response.url.slice(0, 140)}`
    else if (ev.method === 'Network.loadingFailed') k = `FAIL ${ev.params.errorText}`
    else if (ev.method === 'Network.requestWillBeSent') k = `REQ ${ev.params.request.url.slice(0, 140)}`
    if (k) seen.set(k, (seen.get(k) || 0) + 1)
  }
  for (const [k, n] of [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(n + '×', k)
} else if (mode === 'perf') {
  const secs = parseFloat(rest[0]) || 5
  console.log(await evaluate(`new Promise(res => { const eng = (window.markerTracking?.tracker?.scene || window.scene)?.getEngine?.(); const t = []; let last = performance.now(); const h = () => { const n = performance.now(); t.push(n - last); last = n; if (t.length < ${secs} * 60) requestAnimationFrame(h); else { t.sort((a, b) => a - b); res({ frames: t.length, msP50: t[Math.floor(t.length / 2)], msP90: t[Math.floor(t.length * 0.9)], msMax: t[t.length - 1], fps: eng ? eng.getFps() : null }) } }; requestAnimationFrame(h) })`))
} else {
  console.error('unbekannter Modus', mode); process.exit(1)
}
ws.close()
