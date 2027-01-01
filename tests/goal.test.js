// A goal (server/goal.js) on a volume: its chapters counted as one, today's words added, undone, and still there after a
// restart. Against a made-up Anki Card Miner and made-up pages.
import { test, mock, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { scratch } from './helpers.js'

const cards = []
let refuse = null
const looks = []
let marks = null
let bare = []
const filled = []
const knows = new Set()
const NEW = ['傘', '海', '鍵', '靴', '屋根', '荷物', '宿題']
const server = http.createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  const b = JSON.parse(text || '{}')
  const known = new Set(cards.filter((c) => !c.gone).map((c) => c.word))
  const reply = {
    '/manga-read': () => ({ bubbles: [{ box: [0.1, 0.1, 0.2, 0.2], text: Buffer.from(b.picture, 'base64').toString() }] }),
    '/words': () => ({ total: 10, known: 10 - NEW.filter((w) => !known.has(w)).length, words: NEW.filter((w) => !known.has(w)).flatMap((w) => { const l = b.lines.find((x) => x.text.includes(w)); return l ? [{ word: w, reading: w, meaning: 'm', count: 1, surface: w, ...l }] : [] }) }),
    '/words-check': () => { looks.push(b); return marks ? { words: marks } : { words: Object.fromEntries(b.words.map((w) => [w.word, w.word === '荷物' ? { skip: 'name' } : { reading: 'よみ', meaning: `its own ${w.word}` }])) } },
    '/manga-cards': () => ({ cards: bare }),
    '/manga-card-picture': () => { filled.push(b); return { note: b.note } },
    '/word-known': () => { knows[b.known ? 'add' : 'delete'](b.word); return { word: b.word, known: b.known, changed: true } },
    '/word-card': () => (b.word === refuse ? { error: 'Already in Anki.' } : { note: cards.push(b), word: b.word }),
    '/word-card-undo': () => { cards[b.note - 1].gone = true; return { removed: true } },
  }[req.url]?.() || {}
  res.end(JSON.stringify(reply))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.env.KOTATSU_MINER = `http://127.0.0.1:${server.address().port}`
const PAGES = { 1: ['傘と海', '鍵'], 2: ['靴と屋根'], 3: ['荷物と宿題'] }
mock.module(new URL('../server/chapterpages.js', import.meta.url).href, { namedExports: {
  chapterPages: async (id, chapter) => ({ files: PAGES[chapter] }), pagePicture: async (pages, at) => Buffer.from(pages.files[at]), howMany: (pages) => pages.files.length, volumeChapters: () => [1, 2, 3], volumeOf: (id) => (id === 9 ? 1 : undefined),
} })
const { settings } = await import('../server/store.js')
const words = await import('../server/words.js')
const mangawords = await import('../server/mangawords.js')
const goal = await import('../server/goal.js')
after(() => { server.close(); server.closeAllConnections() })
const names = (list) => list.map((w) => w.word)

test('a volume as a goal: counted as one, five a day, undo, one refused, and a restart', { timeout: 20000 }, async () => {
  settings.japaneseWords = true
  const seen = []
  const options = { screen: () => ({ full: async () => false, stop() {} }), pause: 20, listOf: async () => null, change: (s) => seen.push(`${s.part}/${s.parts}`) }
  const { count, add } = await mangawords.count(7, 'v1', options)
  assert.deepEqual([add, count.total, count.known, count.about, names(count.words)], [true, 10, 3, true, NEW])
  assert.deepEqual([...new Set(seen)], ['1/3', '2/3', '3/3'])
  assert.equal(words.last(7, 1), null) // the volume's own count

  assert.equal(await goal.status(), null)
  goal.set(7, 'v1', 'Made up')
  assert.deepEqual(names((await goal.status()).next), NEW.slice(0, 5))
  assert.deepEqual((await goal.add()).did, NEW.slice(0, 5))
  let now = await goal.status()
  assert.deepEqual([names(now.added), now.next, now.known, now.undo], [NEW.slice(0, 5), [], 8, true])
  assert.deepEqual([cards[4].text, cards[4].source, cards[4].title], ['靴と屋根', 'manga', 'Made up'])
  assert.equal(goal.noteOf(7, 'v1', NEW[4]), 5) // for View in Anki
  assert.deepEqual((await goal.add()).did, []) // done for today

  assert.equal((await goal.undo()).did.length, 5)
  now = await goal.status()
  assert.deepEqual([now.added, names(now.next), now.known], [[], NEW.slice(0, 5), 3])

  refuse = '海' // passed over, and the next one instead
  goal.setPerDay(3)
  assert.deepEqual(await goal.add(), { did: ['傘', '鍵', '靴'] })

  const again = await import('../server/goal.js?again') // as after a restart
  now = await again.status()
  assert.deepEqual([now.id, now.part, now.perDay, names(now.added), now.next], [7, 'v1', 3, ['傘', '鍵', '靴'], []])
  again.stop()
  assert.equal(await again.status(), null)
  assert.equal(cards.filter((c) => !c.gone).length, 3) // stopping keeps the cards
  assert.ok(fs.existsSync(path.join(scratch, 'goal.json')))
})

test('a word in a later chapter is cut from that chapter', async () => {
  const made = []
  await mangawords.still(7, 'v1', '荷物', { findPages: async (id, chapter) => { made.push(chapter); return { files: PAGES[chapter] } }, picture: async () => { throw new Error('far enough') } }).still().catch(() => {})
  assert.deepEqual(made, [3])
})

test("Claude's look at the words: names left out of the day but not the list, a word's own meaning on its card, and ticking one brings the next", { timeout: 20000 }, async () => {
  await goal.undo()
  goal.setPerDay(5)
  refuse = null
  assert.deepEqual(names((await goal.status()).next), NEW.slice(0, 5))
  await goal.know('傘', true)
  const now = await goal.status()
  assert.deepEqual(names(now.next), [...NEW.slice(1, 5), '宿題']) // 荷物 is somebody's name there
  assert.deepEqual([now.checking, now.unchecked], [false, false])
  assert.ok(names(words.shown(7, words.last(7, 'v1')).words).includes('荷物'))
  await goal.know('傘', false)
  assert.deepEqual(names((await goal.status()).next), NEW.slice(0, 5))
  const before = cards.length
  await goal.add()
  assert.deepEqual(cards.slice(before).map((c) => [c.word, c.reading, c.meaning]), NEW.slice(0, 5).map((w) => [w, 'よみ', `its own ${w}`]))
  assert.equal(looks.length, 1) // never asked twice
})

test("today's words are the common ones first, and the manga's own come last and are counted apart", async () => {
  const wordcheck = await import('../server/wordcheck.js')
  const look = (w, more) => [{ word: w, ...more }]
  const list = [...look('海', { rank: 300 }), ...look('毛嫌い', { rank: 20000 }), ...look('火影', { rank: 40000 }), ...look('イルカ', { rank: 50000 })]
  assert.deepEqual(names(wordcheck.unsorted(8, list)), ['毛嫌い', '火影', 'イルカ']) // only the rare ones need a look
  marks = { 火影: { special: true }, イルカ: { skip: 'name', special: false }, 毛嫌い: { special: false } }
  await wordcheck.look(8, 'Made up', list.slice(1))
  marks = null
  assert.deepEqual(wordcheck.unsorted(8, list), [])
  assert.deepEqual(names(wordcheck.daily(8, [list[2], list[1], list[0], list[3]])), ['毛嫌い', '海', '火影'])
  assert.deepEqual(names(wordcheck.grouped(8, list).filter((w) => w.own)), ['火影', 'イルカ'])
  assert.equal(wordcheck.ownOf(8, list), 2)
})

test('a chapter as the short-term goal: the volume waits behind it, both share what you learn, and the volume carries on after', { timeout: 20000 }, async () => {
  for (const c of cards) c.gone = true
  goal.stop()
  const options = { screen: () => ({ full: async () => false, stop() {} }), pause: 20 }
  const listOf = async (id, part) => (part === 'v1' ? ['宿題', '鍵', '海', '傘', '靴'].map((text, i) => ({ text, entry: i + 1, times: 1, rank: 10 + i })) : null)
  await mangawords.count(9, 'v1', { ...options, listOf })
  assert.equal(words.last(9, 'v1').words[0].word, '宿題')
  goal.set(9, 'v1', 'Made up')
  await mangawords.readAhead(9, 'v1', () => true, { ...options, listOf: async () => null })
  assert.deepEqual(names(words.last(9, 1).words), ['鍵', '海', '傘']) // read behind it, and in the list's order
  assert.ok(mangawords.still(9, 'v1', '海')) // so its card has a picture

  goal.set(9, 1, 'Made up')
  goal.setPerDay(2)
  let now = await goal.status()
  assert.deepEqual([now.part, now.left, now.then.part, names(now.next)], [1, 3, 'v1', ['鍵', '海']])
  await goal.know('鍵', true)
  assert.ok(!names(words.last(9, 'v1').words).includes('鍵'))
  await goal.know('鍵', false)
  assert.ok(names(words.last(9, 'v1').words).includes('鍵'))
  goal.setPerDay(5)
  assert.equal((await goal.add()).did.length, 3)
  assert.deepEqual(names(words.last(9, 'v1').words), ['宿題', '靴'])
  now = await goal.status()
  assert.deepEqual([now.part, now.left], [1, 0]) // today it stays, with its Undo

  const real = Date.now
  let days = 1
  Date.now = () => real() + days * 86400000
  try {
    now = await goal.status() // the next day: the volume's next chapter
    assert.deepEqual([now.part, now.then.part, now.then.inside, names(now.next)], [2, 'v1', true, ['靴', '屋根']])
    await goal.add()
    days = 2
    assert.deepEqual([(await goal.status()).part, names((await goal.status()).next)], [3, ['宿題', '荷物']])
    await goal.know('宿題', true)
    await goal.know('荷物', true)
    days = 3
    assert.deepEqual([(await goal.status()).part, (await goal.status()).then], ['v1', null]) // after the last, the volume
  } finally { Date.now = real }

  goal.set(9, 1, 'Made up')
  goal.stop(9, 'v1') // only the one behind
  assert.deepEqual([(await goal.status()).part, (await goal.status()).then], [1, null])
  goal.set(9, 'v1', 'Made up')
  assert.equal((await goal.status()).part, 1) // set from the volume, it waits behind too
  goal.stop(9, 1)
  assert.equal((await goal.status()).part, 'v1')
  goal.stop()
})

test('a card made before its chapter was read gets the panel its word is said in', async () => {
  cards.length = 0
  bare = [{ note: 5, word: '靴' }, { note: 6, word: 'ない' }]
  await mangawords.fillPictures(9, [1, 2, 3], { crop: async (page) => page.toString('base64') })
  assert.deepEqual(filled.map((b) => [b.note, Buffer.from(b.picture, 'base64').toString(), b.mediaId]), [[5, '靴と屋根', 9]])
})
