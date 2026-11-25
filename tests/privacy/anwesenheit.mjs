// Anwesenheit (Typ `player`) — genau eine je Konto und Server.
//
// Die App kann ihre Anwesenheit beim Beenden nicht aufräumen, und beim Start
// kennt sie nur, was sie schon geladen hat. Jeder Neustart legte deshalb eine
// weitere an. Der Hook `stampeAnwesenheit` (pb_hooks/main.pb.js) räumt beim
// Anlegen die bisherigen des Kontos weg — und NUR die des Kontos.

export const name = 'Privatsphäre: eine Anwesenheit je Konto'

export async function run(t) {
  const { req } = await import('../_harness.mjs')

  const ich = await t.user('ich')
  const du = await t.user('du')
  const HIER = { lat: 50.4466, lon: 7.5971, altitude: 0 }
  const anlegen = (token, name) => req('/api/collections/objects/records',
    { method: 'POST', token, body: { name, type: 'player', ...HIER, state: { presence: true } } })
  const meine = async (token, uid) => {
    const q = new URLSearchParams({ filter: `type = 'player' && owner = '${uid}'`, perPage: '50' })
    return (await req(`/api/collections/objects/records?${q}`, { token })).data?.items || []
  }

  // ── Neustart für Neustart: es bleibt bei einer ────────────────────────
  const erste = await anlegen(ich.token, 'Anwesenheit')
  t.check('die erste Anwesenheit wird angelegt', erste.status === 200 && !!erste.data?.id, `status ${erste.status}`)
  const zweite = await anlegen(ich.token, 'Anwesenheit')
  t.check('die zweite auch', zweite.status === 200 && !!zweite.data?.id, `status ${zweite.status}`)

  const nachher = await meine(ich.token, ich.id)
  t.check('danach steht genau eine', nachher.length === 1, `${nachher.length} Anwesenheiten`)
  t.check('und zwar die neue', nachher[0]?.id === zweite.data?.id)
  const alt = await req(`/api/collections/objects/records/${erste.data?.id}`, { token: ich.token })
  t.check('die alte ist weg', alt.status === 404, `status ${alt.status}`)

  // ── Nur die EIGENEN gehen weg ─────────────────────────────────────────
  const deine = await anlegen(du.token, 'Anwesenheit')
  t.check('ein anderes Konto legt seine an', deine.status === 200 && !!deine.data?.id)
  const meineDanach = await meine(ich.token, ich.id)
  t.check('meine bleibt dabei stehen', meineDanach.length === 1 && meineDanach[0]?.id === zweite.data?.id)

  // ── Nachführen der Position räumt nichts weg ──────────────────────────
  const upd = await req(`/api/collections/objects/records/${zweite.data?.id}`,
    { method: 'PATCH', token: ich.token, body: { lat: 50.4467 } })
  t.check('die Position lässt sich nachführen', upd.status === 200, `status ${upd.status}`)
  t.check('und die Anwesenheit bleibt eine', (await meine(ich.token, ich.id)).length === 1)

  // ── Andere Typen gehen den Hook nichts an ─────────────────────────────
  const laterne = await t.object(ich.token, { name: 'Laterne', type: 'default', ...HIER, state: {} })
  t.check('ein gewöhnliches Objekt löscht keine Anwesenheit',
    !!laterne.id && (await meine(ich.token, ich.id)).length === 1)

  // Aufräumen — die Anwesenheiten liegen nicht in der Liste des Harness.
  for (const id of [zweite.data?.id, deine.data?.id]) {
    if (id) await req(`/api/collections/objects/records/${id}`, { method: 'DELETE', token: id === deine.data?.id ? du.token : ich.token })
  }
}
