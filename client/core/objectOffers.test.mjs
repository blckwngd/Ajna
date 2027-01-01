// What an object offers: its symbol, "Einsammeln" and its actions.
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }
const { iconOf } = await import('./Appearance.js')
const { ObjectActions } = await import('./ObjectActions.js')
const { applyInteractionSideEffect } = await import('./InteractionReply.js')

const me = { id: 'u1' }
const can = (rec) => ObjectActions.prototype.canCollect.call({ _meFor: () => me }, rec)
const actionsOf = (rec) => {
  const self = Object.create(ObjectActions.prototype)
  self._meFor = () => me
  return self.actionsFor(rec).map(a => a.key)
}

test('a chest looks like a chest, unless it brings its own emoji', () => {
  assert.match(iconOf({ type: 'chest' }), /^<svg/)
  assert.match(iconOf({ type: 'item', appearance: { gltf: '/models/TreasureChest.glb?v=2' } }), /^<svg/)
  assert.equal(iconOf({ type: 'chest', appearance: { emoji: '🧰' } }), '🧰')
  assert.equal(iconOf({ type: 'something' }), '📦')
  assert.equal(iconOf({ type: 'x', appearance: { emoji: '<b>' } }), '&lt;b&gt;')
})

test('only portable objects can be collected, by their owner too', () => {
  assert.equal(can({ type: 'chest', owner: 'u1', state: {} }), false)
  assert.equal(can({ type: 'chest', owner: 'u1', state: { portable: true } }), true)
  assert.equal(can({ type: 'item', owner: 'u2', state: { portable: true } }), true)
  assert.equal(can({ type: 'item', owner: 'u1', carried_by: 'u1', state: { portable: true } }), false)
})

test('a collect action disappears from what is not portable', () => {
  const actions = [{ key: 'collect', label: 'Einsammeln' }, { key: 'examine', label: 'Untersuchen' }]
  assert.deepEqual(actionsOf({ type: 'item', state: { actions } }), ['examine'])
  assert.deepEqual(actionsOf({ type: 'item', state: { actions, portable: true } }), ['collect', 'examine'])
  assert.deepEqual(actionsOf({ type: 'item', state: { actions: actions.slice(0, 1) } }), ['examine'])
})

test('wand and voice do not collect it either', async () => {
  let asked = 0
  const ajna = { pickup: async () => { asked++ } }
  assert.equal((await applyInteractionSideEffect(ajna, { id: 'a', state: {} }, 'collect')).ok, false)
  assert.equal(asked, 0)
  assert.equal((await applyInteractionSideEffect(ajna, { id: 'a', state: { portable: true } }, 'collect')).ok, true)
  assert.equal(asked, 1)
})
