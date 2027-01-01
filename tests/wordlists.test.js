// Counting a manga volume from Jiten's word list, with a made-up Jiten and Anki Card Miner. No page is read for it.
import { test, mock, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import './helpers.js'

let sent = []
const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const b = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  if (req.url === '/words') sent = b.lines
  // Gives the words back in the order they were sent, as when each comes up once.
  res.end(JSON.stringify(req.url === '/words' ? { total: b.lines.length, known: 0, words: b.lines.map((l) => ({ word: l.text, reading: l.text, meaning: 'm', count: 1, surface: l.text, ...l })) } : {}))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.env.KOTATSU_MINER = `http://127.0.0.1:${server.address().port}`
after(() => { server.close(); server.closeAllConnections() })

let ids = 0
const word = (text, occurrences, ...partsOfSpeech) => ({ wordId: ++ids, mainReading: { text }, occurrences, partsOfSpeech })
const WORDS = [word('今[こん]夜[や]', 1, 'noun'), word('里[さと]', 9, 'noun'), word('木[こ]ノ葉[は]', 30, 'place name'), ...Array.from({ length: 200 }, (_, i) => word(`語${i}`, 2, 'noun'))]
let jiten = []
let down = false
const real = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input)
  if (url.hostname === '127.0.0.1') return real(input, init)
  if (down || url.hostname !== 'api.jiten.moe') throw new TypeError('fetch failed')
  jiten.push(url.pathname + url.search)
  const from = Number(url.searchParams.get('offset') || 0)
  const at = url.pathname.replace('/api/media-deck/', '')
  const say = at === 'by-link-id/4/7' ? [70] : at.startsWith('by-link-id') ? []
    : at === '70/detail' ? { data: { mainDeck: { mediaType: 9 }, subDecks: Array.from({ length: from ? 1 : 25 }, (_, i) => ({ deckId: 700 + from + i + 1, originalTitle: `Volume ${from + i + 1}` })) }, totalItems: 26, pageSize: 25 }
    : { data: { words: WORDS.slice(from, from + 200) }, totalItems: WORDS.length }
  return new Response(JSON.stringify(say))
}
mock.module(new URL('../server/chapterpages.js', import.meta.url).href, { namedExports: { chapterPages: async () => null, pagePicture: async () => null, howMany: (pages) => pages.files.length, volumeChapters: () => [], volumeOf: () => undefined } })
const { settings } = await import('../server/store.js')
const wordlists = await import('../server/wordlists.js')
const mangawords = await import('../server/mangawords.js')
const { keepText } = await import('../server/mangatext.js')
settings.japaneseWords = true
const none = { findPages: async () => null, chaptersIn: () => [], screen: () => ({ full: async () => false, stop() {} }), pause: 20 }

test('every volume is found, once', async () => {
  assert.equal(Object.keys(await wordlists.parts(7)).length, 26)
  const asked = jiten.length
  await wordlists.parts(7)
  assert.equal(jiten.length, asked)
  assert.deepEqual(await wordlists.parts(8), {})
})
test('a volume is counted from its list: names out, most said first, and nothing asked twice', async () => {
  const { count, add } = await mangawords.count(7, 'v1', none)
  assert.deepEqual([add, count.total, count.from, count.about], [true, 202, 'Jiten', undefined])
  assert.deepEqual(count.words.slice(0, 2).map((w) => w.word), ['里', '語0'])
  assert.ok(sent.some((l) => l.text === '今夜') && !sent.some((l) => l.text.includes('葉')))
  assert.equal(sent.find((l) => l.text === '里').entry, 2) // the very word Jiten means: さと, not り
  const asked = jiten.length
  await mangawords.count(7, 'v1', none)
  assert.equal(jiten.length, asked)
  assert.equal(mangawords.still(7, 'v1', '里'), null) // no page to cut a picture from
})
test('a card from a list uses the bubble of a chapter that has been read', async () => {
  keepText(7, 4, { of: 1, pages: [[{ box: [0.1, 0.1, 0.2, 0.2], text: '里' }]] })
  await mangawords.count(7, 4, { ...none, listOf: async () => null })
  assert.deepEqual(mangawords.still(7, 'v1', '里', { chaptersIn: () => [3, 4] }).said, { surface: '里', text: '里' })
})
test("Jiten not answering: it says so, unless there are pages to read instead", async () => {
  down = true
  assert.equal((await mangawords.count(7, 'v2', none)).unavailable, 'lists')
  assert.equal((await mangawords.count(7, 3, none)).unavailable, 'pages') // went on to the chapter's pages
  down = false
})
