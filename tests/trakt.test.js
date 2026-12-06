// Trakt (server/trakt.js): device sign-in, finished movies and episodes sent once to your history, and Trakt's watched
// movies counted as seen. Trakt itself is faked.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import './helpers.js'

const ID = 'a'.repeat(64)
const SECRET = 'b'.repeat(64)
const calls = []
let tokenAsks = 0
globalThis.fetch = async (url, options = {}) => {
  const route = new URL(url).pathname
  const body = options.body ? JSON.parse(options.body) : null
  calls.push({ route, body, auth: options.headers?.Authorization || '' })
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  if (route === '/oauth/device/code') return json({ device_code: 'dev', user_code: 'ABCD1234', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 0.05 })
  if (route === '/oauth/device/token') return ++tokenAsks < 2 ? json({}, 400) : json({ access_token: 'tok', refresh_token: 'ref', created_at: Date.now() / 1000, expires_in: 86400 })
  if (route === '/users/settings') return json({ user: { username: 'someone' } })
  if (route === '/sync/history') return json({ added: { movies: 1, episodes: 2 } }, 201)
  if (route === '/sync/watched/movies') return json([{ movie: { title: 'Heat', year: 1995 } }])
  return json({}, 404)
}

const store = await import('../server/store.js')
const trakt = await import('../server/trakt.js')
const seen = await import('../server/seen.js')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('a wrong-looking app is refused', () => {
  assert.throws(() => trakt.setApp('nope', 'nope'), /Client ID/)
})

test('device sign-in: a code to type, then Kotatsu is let in', async () => {
  trakt.setApp(ID, SECRET)
  const login = await trakt.startLogin()
  assert.equal(login.code, 'ABCD1234')
  assert.equal(trakt.status().login.code, 'ABCD1234')
  for (let i = 0; i < 40 && !trakt.status().connected; i++) await wait(50)
  assert.equal(trakt.status().connected, true)
  assert.equal(trakt.status().login, null)
  assert.equal(store.settings.trakt.access, 'tok')
  for (let i = 0; i < 40 && trakt.status().user !== 'someone'; i++) await wait(25)
  assert.equal(trakt.status().user, 'someone')
})

test('finished movies and episodes go once; anime and unknown ids stay out', async () => {
  trakt.useFinished(() => [
    { type: 'movie', videoId: 'tt0113277', at: Date.UTC(2026, 10, 1) },
    { type: 'series', videoId: 'tt0903747:1:1', at: Date.UTC(2026, 10, 2) },
    { type: 'series', videoId: 'tt0903747:1:2', at: Date.UTC(2026, 10, 3) },
    { type: 'anime', videoId: 'tt1234567:1:1', at: 1 },
    { type: 'series', videoId: 'kitsu:1:2', at: 1 },
  ])
  calls.length = 0
  await trakt.sync()
  const sent = calls.find((c) => c.route === '/sync/history')
  assert.ok(sent, 'history sent')
  assert.equal(sent.auth, 'Bearer tok')
  assert.deepEqual(sent.body.movies, [{ ids: { imdb: 'tt0113277' }, watched_at: '2026-11-01T00:00:00.000Z' }])
  assert.equal(sent.body.shows.length, 1)
  assert.deepEqual(sent.body.shows[0].seasons, [{ number: 1, episodes: [{ number: 1, watched_at: '2026-11-02T00:00:00.000Z' }, { number: 2, watched_at: '2026-11-03T00:00:00.000Z' }] }])
  assert.equal(trakt.status().sent, 3)
  // Trakt's watched movies count as seen.
  assert.equal(seen.isSeen({ id: 'tt0113277x', type: 'movie', name: 'Heat', year: '1995' }), true)
  calls.length = 0
  await trakt.sync()
  assert.ok(!calls.some((c) => c.route === '/sync/history'), 'nothing sent twice')
})

test('signing out keeps the app but drops the sign-in', () => {
  trakt.signOut()
  assert.equal(trakt.status().connected, false)
  assert.equal(trakt.status().app, true)
})

// seen.js keeps a timer running (Letterboxd checks), which would hold this test file open.
after(() => setImmediate(() => process.exit(0)))
