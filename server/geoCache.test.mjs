// node server/geoCache.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GeoMemoryCache, HEAP_PER_JSON_CHAR } from './geoCache.js'

const HOUR = 3600_000
const make = (chars, opts = {}) => {
  const clock = { t: 0 }
  const cache = new GeoMemoryCache({
    maxBytes: chars * HEAP_PER_JSON_CHAR, ttlMs: 12 * HOUR, now: () => clock.t, ...opts })
  const put = (key, length) => cache.set(key, { ts: clock.t, payload: { key } }, length)
  return { cache, clock, put }
}

test('ever new areas never exceed the budget', () => {
  const { cache, clock, put } = make(1000)
  for (let i = 0; i < 2000; i++) {
    clock.t += 60_000
    put(`ways|${i}`, 50 + (i * 37) % 200)
    assert.ok(cache.bytes <= cache.maxBytes)
  }
  assert.ok(cache.size > 3)
  const sum = [...cache.map.values()].reduce((s, e) => s + e.bytes, 0)
  assert.equal(cache.bytes, sum)
})

test('the least recently used entry goes first', () => {
  const { cache, put } = make(300)
  put('a', 100); put('b', 100); put('c', 100)
  assert.ok(cache.get('a'))
  put('d', 100)
  assert.equal(cache.get('b'), null)
  for (const k of ['a', 'c', 'd']) assert.ok(cache.get(k), k)
})

test('expired entries are dropped without being asked for', () => {
  const { cache, clock, put } = make(1000)
  put('old', 100)
  clock.t = 13 * HOUR
  put('new', 100)
  assert.deepEqual([...cache.fresh()].map(([k]) => k), ['new'])
  cache.prune()
  assert.equal(cache.size, 1)
  assert.equal(cache.bytes, 100 * HEAP_PER_JSON_CHAR)
})

test('expired entries make room before fresh ones are evicted', () => {
  const { cache, clock, put } = make(300)
  put('fresh-later', 100)
  put('dead', 100)
  clock.t = 13 * HOUR
  put('fresh-later', 100)
  put('x', 100); put('y', 100)
  for (const k of ['fresh-later', 'x', 'y']) assert.ok(cache.get(k), k)
})

test('replacing an entry does not count it twice', () => {
  const { cache, put } = make(1000)
  put('a', 100); put('a', 200)
  assert.equal(cache.size, 1)
  assert.equal(cache.bytes, 200 * HEAP_PER_JSON_CHAR)
})

test('an answer larger than the budget leaves the others alone', () => {
  const { cache, put } = make(300)
  put('a', 100); put('huge', 301)
  assert.ok(cache.get('a'))
  assert.equal(cache.get('huge'), null)
})
