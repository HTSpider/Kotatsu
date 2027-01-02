// A chapter's grammar (server/grammar.js): found, looked at, learnt five a day, ticked and taken back. Against a made-up Anki Card Miner.
import { test, mock, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import './helpers.js'

const asked = []
let shut = 1 // Anki is still opening
const cards = []
let broken = true
let slow = 2 // how often it's still working
const point = (n, more = {}) => ({ pattern: `〜形${n}`, in_line: `形${n}`, meaning: `m${n}`, how: 'h', explanation: 'x', english: 'e', bubble: 0, uses: 99 - n, card: null, before: null, ...more })
let found = [point(0, { card: { note: 1, front: '形', back: 'b', sure: true } }), point(1, { card: { note: 2, front: '近い', back: 'b', sure: false } }), ...Array.from({ length: 38 }, (_, n) => point(n + 2))]
const server = http.createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  const b = JSON.parse(text || '{}')
  asked.push([req.url, b])
  const reply = {
    '/manga-grammar': () => (shut-- > 0 ? { error: "Can't reach Anki. Please open it and try again." } : broken ? { error: 'The limit is reached.' } : slow-- > 0 ? { working: true } : { points: found }),
    // The third is wrong: the two looks didn't agree.
    '/manga-grammar-check': () => ({ notes: b.points.map((p) => (p.meaning === 'm3' ? { out: 'no' } : { ...p, meaning: `${p.meaning} put right`, printed: `これは${p.in_line}！`, card: p.card && { ...p.card, kind: p.card.sure ? 'have' : 'near' } })) }),
    '/word-known': () => ({ changed: true }),
    '/grammar-card': () => ({ note: cards.push(b) }),
    '/word-card-undo': () => { cards[b.note - 1].gone = true; return { removed: true } },
  }[req.url]?.() || {}
  res.end(JSON.stringify(reply))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.env.KOTATSU_MINER = `http://127.0.0.1:${server.address().port}`
mock.module(new URL('../server/chapterpages.js', import.meta.url).href, { namedExports: {
  chapterPages: async () => ({ files: ['a'] }), pagePicture: async () => Buffer.from('page'), howMany: () => 1, firstPage: () => 35, volumeChapters: () => [], volumeOf: () => 1,
} })
const { settings } = await import('../server/store.js')
const player = await import('../server/player.js')
mock.module(new URL('../server/player.js', import.meta.url).href, { namedExports: { ...player, cropPicture: async () => 'AAAA' } })
await import('../server/words.js')
const { keepText } = await import('../server/mangatext.js')
const grammar = await import('../server/grammar.js')
after(() => { server.close(); server.closeAllConnections() })
const until = async (chapter, state) => { for (;;) { const now = grammar.list(5, chapter); if (now.state === state) return now; await new Promise((r) => setTimeout(r, 10)) } }

test("a chapter's grammar: found once, five a day, ticked, taken back", { timeout: 20000 }, async () => {
  settings.japaneseWords = true
  assert.equal(grammar.list(5, 1).state, 'none') // not read yet
  for (const n of [1, 2]) keepText(5, n, { of: 1, pages: [[{ box: [0.1, 0.1, 0.2, 0.2], text: '形' }]] })
  assert.equal(grammar.list(5, 1).state, 'find')
  grammar.find(5, 1, 'Made up')
  assert.equal(grammar.list(5, 1).state, 'find') // never by itself before you've asked once
  grammar.find(5, 1, 'Made up', true)
  assert.equal(grammar.list(5, 1).state, 'working')
  assert.equal((await until(1, 'find')).problem, 'The limit is reached.') // it says why, and can be pressed again
  broken = false
  grammar.find(5, 1, 'Made up', true)
  let now = await until(1, 'ready')
  assert.deepEqual([now.total, now.have.length, now.learn.length, now.learn.some((p) => p.meaning.startsWith('m3 '))], [39, 1, 38, false])
  assert.deepEqual([now.main, now.learn.filter((p) => !p.main).length], [39, 0])
  assert.deepEqual([now.learn[0].near.front, now.learn[0].page, now.learn[0].meaning], ['近い', 35, 'm1 put right'])
  assert.equal(asked.filter(([url]) => url === '/manga-grammar-check').length, 2)
  assert.equal(cards.length, 0) // finding it never makes a card

  await grammar.know('形1', true)
  assert.deepEqual(grammar.list(5, 1).next, ['形2', '形4', '形5', '形6', '形7'])
  await grammar.know('形1', false)
  const { next } = grammar.list(5, 1)
  assert.deepEqual(await grammar.add(5, 1, [...next, '形9'], 'Made up', true), {})
  now = grammar.list(5, 1)
  assert.deepEqual([cards.length, now.today, now.next[0], new Date(now.again).getHours(), now.undo], [5, 5, '形7', 7, true])
  assert.deepEqual([cards[1].text, cards[1].in_line, cards[1].picture], ['これは形2！', '形2', 'AAAA'])
  await grammar.add(5, 1, ['形7'], 'Made up', true)
  assert.equal(cards.length, 5) // tomorrow
  await grammar.add(5, 1, ['形7'], 'Made up', false) // its own +
  await grammar.undo('形7')
  assert.deepEqual(await grammar.undo(), {})
  assert.deepEqual([cards.filter((c) => !c.gone).length, grammar.list(5, 1).next], [0, next])

  // The next chapter: a point from before is the same one, however it's written now.
  found = [point(70, { before: 2 }), point(71)]
  await grammar.know('形2', true)
  grammar.find(5, 2, 'Made up') // your goal has moved on
  now = await until(2, 'ready')
  assert.deepEqual([now.have.map((p) => p.key), now.learn.map((p) => p.key)], [['形2'], ['形71']])
  settings.japaneseWords = false
  assert.deepEqual(grammar.list(5, 1), { state: 'none' })
})
