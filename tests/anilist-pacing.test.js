// AniList pacing (server/anilist.js): background bursts stay under AniList's limit, a page goes first, and one
// "slow down" no longer fails pages straight away.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers.js'

const calls = []
let answer = () => null // a test can make the next answers a 429
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body)
  calls.push({ at: Date.now(), page: body.query.includes('Media(id:') })
  const special = answer()
  if (special) return special
  const media = { id: 1, title: { userPreferred: 'X' }, genres: [], coverImage: {}, startDate: {}, relations: { edges: [] }, staff: { nodes: [] } }
  const data = body.query.includes('Page(') ? { Page: { media: [] } } : { Media: media }
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'x-ratelimit-limit': '30' } })
}

const anilist = await import('../server/anilist.js')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('a background burst is paced, and a page asked after it goes first', async () => {
  const start = Date.now()
  for (let i = 0; i < 40; i++) anilist.inBackground(() => anilist.browseManga({ genre: `G${i}`, sort: 'POPULARITY_DESC' })).catch(() => {})
  await wait(50)
  const asked = Date.now()
  await anilist.mangaMedia(101)
  const page = calls.find((c) => c.page)
  assert.ok(page.at - asked < 500, 'the page did not wait behind the background work')
  await wait(1000)
  const firstSecond = calls.filter((c) => c.at - start < 1100).length
  assert.ok(firstSecond <= 3, `background sent ${firstSecond} requests in its first second`)
})

test('after a "slow down", a page waits and asks again instead of failing', async () => {
  let once = true
  answer = () => {
    if (!once) return null
    once = false
    return new Response('{}', { status: 429, headers: { 'retry-after': '1' } })
  }
  const asked = Date.now()
  const m = await anilist.mangaMedia(202)
  assert.equal(m.id, 1)
  assert.ok(Date.now() - asked >= 900, 'it waited out the retry-after')
})
