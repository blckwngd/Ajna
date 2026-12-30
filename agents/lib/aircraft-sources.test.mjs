import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pauseFor, readV2, sourceChain } from './aircraft-sources.mjs'

const headers = (o) => ({ get: (k) => o[k] ?? null })

test('both spellings of the v2 answer are read', () => {
  assert.deepEqual(readV2({ ac: [1], now: 1798623406000 }), { list: [1], nowMs: 1798623406000 })
  assert.deepEqual(readV2({ aircraft: [1, 2], now: 1798623406 }), { list: [1, 2], nowMs: 1798623406000 })
  assert.deepEqual(readV2(null).list, [])
})

test('a spent daily limit pauses until it resets, not for a minute', () => {
  assert.equal(pauseFor(429, headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '51793' })), 51793000)
  assert.equal(pauseFor(429, headers({ 'retry-after': '5' })), 5000)
  assert.equal(pauseFor(429, headers({})), 60000)
  assert.equal(pauseFor(429, headers({ 'retry-after': '99999999' })), 24 * 3600000)
  assert.equal(pauseFor(403, headers({})), 6 * 3600000)
  assert.equal(pauseFor(502, headers({})), 60000)
})

test('the next feed takes over and the first comes back', () => {
  let t = 0
  const c = sourceChain(['a', 'b'], () => t)
  assert.equal(c.current(), 'a')
  c.pause('a', 100)
  assert.equal(c.current(), 'b')
  c.pause('b', 500)
  assert.equal(c.current(), null)
  t = 100
  assert.equal(c.current(), 'a')
})
