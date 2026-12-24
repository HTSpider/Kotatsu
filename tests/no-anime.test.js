// Popular movies and shows leave anime out: what's on the anime list, and Japanese animation too new to be on it.
import './helpers.js'
import test from 'node:test'
import assert from 'node:assert/strict'

const real = globalThis.fetch
globalThis.fetch = async () => new Response(JSON.stringify(Array.from({ length: 1001 }, (_, i) => ({ anilist_id: i + 1, imdb_id: `tt${1000 + i}` }))))
const { withoutAnime } = await import('../server/animeids.js')

test('anime is left out of movies and shows, other animation stays', async () => {
  const list = [
    { id: 'tt1000', type: 'series', genres: ['Drama'] }, // on the anime list
    { id: 'tt9001', type: 'series', genres: ['Animation'] }, // Japanese, not on the list yet
    { id: 'tt9002', type: 'series', genres: ['Animation'] }, // American cartoon
    { id: 'tt9003', type: 'series', genres: ['Drama'] }, // Japanese live action
  ]
  const country = { tt9001: 'Japan', tt9002: 'United States', tt9003: 'Japan' }
  const left = await withoutAnime(list, async (type, id) => ({ country: country[id] }))
  assert.deepEqual(left.map((m) => m.id), ['tt9002', 'tt9003'])
  globalThis.fetch = real
})
