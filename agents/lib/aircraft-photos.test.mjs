import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aircraftPhotos, photoFrom } from './aircraft-photos.mjs'

const good = { image: 'https://airport-data.com/images/a.jpg', link: 'https://airport-data.com/aircraft/photo/1', photographer: 'Jo' }
const tick = (ms = 20) => new Promise(done => setTimeout(done, ms))

test('only pictures of the service itself, with their credit', () => {
  assert.deepEqual(photoFrom({ data: [good] }), { photo: good.image, photo_by: 'Jo', photo_link: good.link })
  assert.equal(photoFrom({ data: [{ ...good, image: 'https://evil.example/a.jpg' }] }), null)
  assert.equal(photoFrom({ data: [{ ...good, link: 'javascript:alert(1)' }] }), null)
  assert.equal(photoFrom({ status: 404 }), null)
})

test('every aircraft is asked for once, also without a picture', async () => {
  const asked = []
  const photos = aircraftPhotos({ gapMs: 1, fetchFn: async (u) => { asked.push(u.match(/m=(\w+)/)[1]); return { ok: true, status: 200, json: async () => u.includes('4CADB8') ? { data: [good] } : { data: [] } } } })
  assert.equal(photos.get('4cadb8'), null, 'not known yet')
  photos.get('abcdef'); photos.get('4cadb8'); photos.get('no hex')
  await tick(60)
  assert.equal(photos.get('4cadb8').photo_by, 'Jo')
  assert.equal(photos.get('abcdef'), null)
  await tick()
  assert.deepEqual(asked, ['4CADB8', 'ABCDEF'])
})

test('aircraft that left are not asked for any more', async () => {
  const asked = []
  const photos = aircraftPhotos({ gapMs: 5, fetchFn: async (u) => { asked.push(u); return { ok: false, status: 404 } } })
  photos.get('aaaaaa'); photos.get('bbbbbb')
  photos.keepOnly(new Set())
  await tick(40)
  assert.equal(asked.length, 1)
})
