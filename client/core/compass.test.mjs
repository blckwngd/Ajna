// A phone at rest sends no orientation events. The heading must survive that,
// but not a trip to the background.
import test from 'node:test'
import assert from 'node:assert/strict'

const win = new EventTarget()
const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
globalThis.window = win
globalThis.document = doc
globalThis.screen = {}
globalThis.localStorage = { getItem: () => null, setItem: () => {} }

const { startCompass, currentHeading } = await import('./Compass.js')

const turnTo = (deg) => win.dispatchEvent(Object.assign(new Event('deviceorientationabsolute'),
  { alpha: (360 - deg) % 360, beta: 0, gamma: 0, absolute: true }))
const setVisibility = (v) => { doc.visibilityState = v; doc.dispatchEvent(new Event('visibilitychange')) }

test('no sensor means no heading', () => {
  startCompass()
  assert.equal(currentHeading(), null)
})

test('the heading stays valid while the phone rests', (t) => {
  turnTo(188)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * 60_000 })
  assert.equal(Math.round(currentHeading()), 188)
})

test('the background drops it, the next event sets it without a tail', () => {
  setVisibility('hidden')
  assert.equal(currentHeading(), null)
  setVisibility('visible')
  assert.equal(currentHeading(), null)
  turnTo(20)
  assert.equal(Math.round(currentHeading()), 20)
})
