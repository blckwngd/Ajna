// node --test client/core/ArPassthrough.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { pickDefaultCamera } from './ArPassthrough.js'

const dev = (label, deviceId = label) => ({ kind: 'videoinput', label, deviceId })

test('the default camera is the lowest-numbered back camera (Android: camera 0 = main lens)', () => {
  // the Fairphone 5's list, in the order Chrome gives it
  const fp5 = [dev('camera 1, facing front', 'a79f'), dev('camera 2, facing back', '0b73'), dev('camera 0, facing back', 'f6e2')]
  assert.deepEqual(pickDefaultCamera(fp5), { id: 'f6e2', label: 'camera 0, facing back', n: 0 })
  assert.equal(pickDefaultCamera([dev('camera 1, facing front')]), null, 'front only')
  assert.equal(pickDefaultCamera([dev('', 'x'), { kind: 'videoinput', deviceId: 'y' }]), null, 'no labels yet (no permission)')
  assert.equal(pickDefaultCamera([dev('Integrated Webcam'), { kind: 'audioinput', label: 'camera 0, facing back', deviceId: 'm' }]), null, 'desktop: nothing numbered, microphones ignored')
  assert.equal(pickDefaultCamera([dev('camera 3, facing back', 'c3'), dev('camera 2, facing back', 'c2')]).id, 'c2')
  assert.equal(pickDefaultCamera(null), null)
})
