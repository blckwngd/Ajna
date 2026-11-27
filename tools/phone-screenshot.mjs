// Screenshot of the attached Android phone via adb, saved as PNG — for handing
// to a reviewer at the exact moment something is on the screen.
//
//   npm run phone:shot            → ~/Desktop/ajna-phone-<date>-<time>.png
//   npm run phone:shot -- <dir>   → into that folder
//
// adb: ADB env var, else the SDK's platform-tools under %LOCALAPPDATA%, else PATH.
// The adb server is started first in its own call: a screencap through
// spawnSync hangs while the daemon it forks keeps the pipes open.

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const candidates = [process.env.ADB, join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe')].filter(Boolean)
const adb = candidates.find(p => existsSync(p)) || 'adb'
const dir = process.argv[2] || join(process.env.USERPROFILE || process.env.HOME || '.', 'Desktop')
mkdirSync(dir, { recursive: true })
const d = new Date()
const two = n => String(n).padStart(2, '0')
const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
const out = join(dir, `ajna-phone-${stamp}.png`)

spawnSync(adb, ['start-server'], { stdio: 'ignore', timeout: 15000 })
const r = spawnSync(adb, ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 })
if (r.error || r.status !== 0 || !r.stdout?.length) {
  console.error('Screenshot fehlgeschlagen:', r.error?.message || r.stderr?.toString().trim() || `adb exit ${r.status}`)
  console.error('Telefon per USB angeschlossen und USB-Debugging erlaubt?')
  process.exit(1)
}
writeFileSync(out, r.stdout)
console.log(out)
