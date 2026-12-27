// The words of an episode (server/words.js), against a made-up Anki Card Miner: a normal reply, closed, too old, Anki
// not ready, slow, and no subtitles. Never the real one.
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { scratch } from './helpers.js'

// ----- The made-up miner -----
const asked = [] // [path, body]
let answers = {}
const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  asked.push([req.url, body])
  const answer = answers[req.url]
  if (!answer) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<html>404</html>') } // as an older one does
  const reply = JSON.stringify(await answer(body))
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(reply)
})
const listen = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
const shut = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
await listen(0)
const { port } = server.address()
process.env.KOTATSU_MINER = `http://127.0.0.1:${port}`
const words = await import('../server/words.js')
const player = await import('../server/player.js')
const { settings } = await import('../server/store.js')
after(() => (server.listening ? shut() : null))

const LINES = [{ text: '（夢子）\n約束を忘れないで', start: 1, end: 2.5 }]
const word = (w, more = {}) => ({ word: w, reading: w, meaning: 'meaning', count: 1, surface: w, text: `${w}です`, start: 1, end: 2.5, ...more })
const counted = (...list) => ({ total: list.length + 10, known: 10, words: list.map((w) => (typeof w === 'string' ? word(w) : w)) })
const linesFor = async () => LINES
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const made = () => { try { return JSON.parse(fs.readFileSync(path.join(scratch, 'words-made.json'), 'utf8')) } catch { return { added: 0, marked: 0 } } }
beforeEach(() => { asked.length = 0; answers = {} })

// ----- Settings › Japanese words -----

test('off until switched on: a fresh install refuses everything, and the miner is never asked, not even whether it is open', async () => {
  let touched = 0
  const touch = () => { touched++ }
  server.on('connection', touch)
  answers = Object.fromEntries(['/words', '/word-known', '/word-card', '/word-card-undo'].map((p) => [p, () => counted('約束')]))
  fs.writeFileSync(path.join(scratch, 'words', '50-1.json'), JSON.stringify(counted('約束'))) // a count from before
  const refused = async () => {
    let lines = 0
    assert.equal(words.on(), false)
    assert.equal(words.last(50, 1), null)
    assert.deepEqual(await words.fresh(50, 1, { linesFor: async () => { lines++; return LINES } }), { count: null, add: false, mark: false })
    assert.equal(lines, 0) // no subtitles fetched either
    for (const reply of [await words.mark(50, 1, '約束', true), await words.add(50, 1, '約束', '', null)]) assert.match(reply.error, /off in Settings/)
    assert.ok((await words.undoAdd(50, 1, '約束')).error)
  }
  assert.equal('japaneseWords' in settings, false)
  await refused()
  for (const value of [false, null, 'true', 1]) { settings.japaneseWords = value; await refused() }
  assert.deepEqual([asked, touched], [[], 0])
  settings.japaneseWords = true // at once, and on for the rest of these tests
  assert.equal(words.last(50, 1).total, 11)
  assert.equal((await words.fresh(50, 1, { linesFor })).count.total, 11)
  assert.equal(asked.length, 1)
  server.off('connection', touch)
})

test('switched off while a count, a tick and a + are under way: nothing more is asked, and nothing is left hanging', async () => {
  answers['/words'] = () => counted('一つ', '二つ')
  await words.fresh(51, 1, { linesFor })
  await words.fresh(51, 2, { linesFor })
  asked.length = 0
  answers['/words'] = async () => { await later(150); return counted('一つ') }
  answers['/word-known'] = async (b) => { await later(150); return { ...b, changed: true } }
  answers['/word-card'] = (b) => ({ note: 1, word: b.word, deck: 'Made up' })
  const slow = { key: 'slow', input: 'none', info: later(150).then(() => { throw new Error('gone') }), have: async () => [true], cues: { ja: [{ start: 1, end: 2, text: '二つです' }], en: [] } }
  const first = words.fresh(51, 1, { linesFor })
  const waiting = words.fresh(51, 2, { linesFor })
  const tick = words.mark(51, 1, '一つ', true)
  const plus = words.add(51, 1, '二つ', '', slow) // still cutting its picture
  await later(50)
  settings.japaneseWords = false
  const NOTHING = { count: null, add: false, mark: false }
  assert.deepEqual([await first, await waiting], [NOTHING, NOTHING])
  assert.equal((await tick).changed, true) // Anki Card Miner already had it, so it's kept
  assert.match((await plus).error, /off in Settings/)
  assert.deepEqual(asked.map(([p]) => p).sort(), ['/word-known', '/words'])
  settings.japaneseWords = true
  assert.deepEqual(words.last(51, 1).words.map((w) => w.word), ['二つ']) // the word that got no card is still there
  assert.equal((await words.fresh(51, 2, { linesFor })).count.total, 11)
})

// ----- Counting -----

test('a normal reply: the count is given, kept, and the lines go as they are', async () => {
  answers['/words'] = () => counted('約束', '忘れる')
  assert.equal(words.last(1, 1), null)
  const reply = await words.fresh(1, 1, { linesFor })
  assert.deepEqual([reply.count.known, reply.count.total, reply.add, reply.mark], [10, 12, true, true])
  assert.deepEqual(asked, [['/words', { lines: LINES }]])
  assert.deepEqual(words.last(1, 1).words.map((w) => w.word), ['約束', '忘れる'])
})

test('closed: the last count, without + or the tick', async () => {
  answers['/words'] = () => counted('約束')
  await words.fresh(2, 1, { linesFor })
  await shut()
  const reply = await words.fresh(2, 1, { linesFor })
  assert.deepEqual([reply.count.total, reply.add, reply.mark], [11, false, false])
  assert.equal((await words.fresh(2, 9, { linesFor })).count, null) // never counted: nothing to show
  const marked = await words.mark(2, 1, '約束', true)
  assert.equal(marked.closed, true)
  assert.equal(words.last(2, 1).words.length, 1) // the word is still new
  await listen(port)
})

test('an older miner: no count, even with one from before', async () => {
  answers['/words'] = () => counted('約束')
  await words.fresh(3, 1, { linesFor })
  answers = {}
  assert.deepEqual(await words.fresh(3, 1, { linesFor }), { count: null, add: false, mark: false, unavailable: 'old' })
})

test('Anki not ready: the last count, with the tick but no +; nothing without one, and nothing saved over it', async () => {
  answers['/words'] = () => counted('約束')
  await words.fresh(4, 1, { linesFor })
  answers['/words'] = () => ({ error: "Can't reach Anki. Please open it and try again." })
  const reply = await words.fresh(4, 1, { linesFor })
  assert.deepEqual([reply.count.total, reply.add, reply.mark], [11, false, true])
  assert.equal((await words.fresh(4, 2, { linesFor })).count, null)
  assert.equal(words.last(4, 1).total, 11)
})

test('no Japanese subtitles: nothing, and the miner is never asked', async () => {
  const reply = await words.fresh(5, 1, { linesFor: async () => [] })
  assert.deepEqual(reply, { count: null, add: false, mark: false, unavailable: 'empty' })
  assert.deepEqual(asked, [])
})

test('a slow reply: the last count is there meanwhile, asking twice counts once, and a tick made meanwhile holds', async () => {
  answers['/words'] = () => counted('約束', '忘れる')
  await words.fresh(6, 1, { linesFor })
  asked.length = 0
  answers['/words'] = async () => { await later(400); return counted('約束', '忘れる') }
  answers['/word-known'] = (b) => ({ ...b, changed: true })
  const first = words.fresh(6, 1, { linesFor })
  const second = words.fresh(6, 1, { linesFor })
  await later(100)
  assert.equal(words.last(6, 1).total, 12)
  await words.mark(6, 1, '約束', true)
  const [a, b] = await Promise.all([first, second])
  assert.equal(a, b)
  assert.equal(asked.filter(([p]) => p === '/words').length, 1)
  assert.deepEqual(a.count.words.map((w) => w.word), ['忘れる'])
  assert.equal(a.count.known, 11)
})

test('looking through many pages: the miner counts one at a time, and pages already left are never asked about', async () => {
  let active = 0
  let most = 0
  answers['/words'] = async () => { most = Math.max(most, ++active); await later(150); active--; return counted('約束') }
  const pages = Array.from({ length: 10 }, (_, i) => {
    const left = new AbortController()
    return { left, reply: words.fresh(100 + i, 1, { linesFor, signal: left.signal }) }
  })
  await later(50)
  for (const p of pages.slice(0, 9)) p.left.abort()
  const back = words.fresh(105, 1, { linesFor }) // and back to one of them
  const replies = await Promise.all(pages.map((p) => p.reply))
  assert.equal(replies[9].count.total, 11)
  assert.equal((await back).count.total, 11)
  assert.equal(most, 1)
  assert.equal(asked.length, 3) // the one it had started, the one gone back to, and the one on screen
  assert.equal(words.last(100, 1).total, 11) // the one it had started is kept
})

test('words said again in later episodes go first, from counts and subtitles already here', async () => {
  answers['/words'] = () => counted('賭け', '約束')
  await words.fresh(7, 3, { linesFor })
  answers['/words'] = () => counted('学校', '忘れる', '約束', '校長')
  const reply = await words.fresh(7, 2, { linesFor, laterTexts: async () => ['校長が来た'] })
  assert.deepEqual(reply.count.words.map((w) => w.word), ['約束', '校長', '学校', '忘れる'])
  // An earlier episode, or another show, doesn't count.
  answers['/words'] = () => counted('学校', '賭け')
  assert.deepEqual((await words.fresh(7, 4, { linesFor })).count.words.map((w) => w.word), ['学校', '賭け'])
  assert.deepEqual((await words.fresh(77, 1, { linesFor })).count.words.map((w) => w.word), ['学校', '賭け'])
})

test("later episodes' subtitles are never waited for: the count comes first, and the kept list takes their order", async () => {
  answers['/words'] = () => counted('学校', '校長')
  let read
  const began = Date.now()
  const slow = new Promise((resolve) => { read = resolve })
  const reply = await words.fresh(70, 1, { linesFor, laterTexts: () => slow })
  assert.ok(Date.now() - began < 1000)
  assert.deepEqual(reply.count.words.map((w) => w.word), ['学校', '校長'])
  read(['校長が来た'])
  await later(20)
  assert.deepEqual(words.last(70, 1).words.map((w) => w.word), ['校長', '学校'])
  assert.deepEqual([words.last(70, 1).total, words.last(70, 1).known], [12, 10])
})

// ----- The tick -----

test('the tick takes the word out, and undo puts it back where it was', async () => {
  answers['/words'] = () => counted('一つ', '二つ', '三つ')
  answers['/word-known'] = (b) => ({ ...b, changed: true })
  await words.fresh(8, 1, { linesFor })
  const before = made().marked
  assert.deepEqual(await words.mark(8, 1, '二つ', true), { known: true, changed: true, count: { total: 13, known: 11 } })
  assert.deepEqual(words.last(8, 1).words.map((w) => w.word), ['一つ', '三つ'])
  assert.equal(made().marked, before + 1)
  assert.deepEqual(await words.mark(8, 1, '二つ', false), { known: false, changed: true, count: { total: 13, known: 10 } })
  assert.deepEqual(words.last(8, 1).words.map((w) => w.word), ['一つ', '二つ', '三つ'])
  assert.equal(made().marked, before)
})

test('a word known already: changed is passed on, and it is not counted as marked', async () => {
  answers['/words'] = () => counted('一つ')
  answers['/word-known'] = (b) => ({ ...b, changed: false })
  await words.fresh(9, 1, { linesFor })
  const before = made().marked
  const reply = await words.mark(9, 1, '一つ', true)
  assert.deepEqual([reply.changed, reply.count.known], [false, 11])
  assert.equal(made().marked, before)
})

// ----- + -----

test('+ with no video open sends the word and sentence only', async () => {
  answers['/words'] = () => counted(word('忘れる', { reading: 'わすれる', surface: '忘れない', text: '約束を忘れないで' }))
  answers['/word-card'] = (b) => ({ note: 1, word: b.word, deck: 'Made up' })
  await words.fresh(10, 1, { linesFor })
  const before = made().added
  const reply = await words.add(10, 1, '忘れる', 'Kakegurui', null)
  assert.deepEqual(reply, { ok: true, note: 1, pictured: false, count: { total: 11, known: 11 } })
  assert.deepEqual(asked.at(-1), ['/word-card', { word: '忘れる', reading: 'わすれる', surface: '忘れない', text: '約束を忘れないで', title: 'Kakegurui', mediaId: 10 }])
  assert.equal(made().added, before + 1)
})

test('+ pressed twice makes one card; a refusal leaves the word in the list', async () => {
  answers['/words'] = () => counted('約束', '忘れる')
  answers['/word-card'] = async (b) => { await later(100); return b.word === '約束' ? { note: 1, word: b.word, deck: 'Made up' } : { error: '忘れる is already in Made up.' } }
  await words.fresh(11, 1, { linesFor })
  await Promise.all([words.add(11, 1, '約束', '', null), words.add(11, 1, '約束', '', null)])
  assert.equal(asked.filter(([p]) => p === '/word-card').length, 1)
  assert.match((await words.add(11, 1, '忘れる', '', null)).error, /already/)
  assert.deepEqual(words.last(11, 1).words.map((w) => w.word), ['忘れる'])
})

test("+'s Undo takes that card out, puts the word back where it was, and takes one off the number added", async () => {
  answers['/words'] = () => counted('一つ', '二つ', '三つ')
  answers['/word-card'] = (b) => ({ note: 1766700000000, word: b.word, deck: 'Made up' })
  answers['/word-card-undo'] = (b) => ({ note: b.note, removed: true })
  await words.fresh(14, 1, { linesFor })
  const before = made().added
  await words.add(14, 1, '二つ', '', null)
  assert.equal(made().added, before + 1)
  asked.length = 0
  // Pressed on the page and in the player at once: asked for once.
  const replies = await Promise.all([words.undoAdd(14, 1, '二つ'), words.undoAdd(14, 1, '二つ')])
  for (const reply of replies) assert.deepEqual(reply, { ok: true, count: { total: 13, known: 10 } })
  assert.deepEqual(asked, [['/word-card-undo', { note: 1766700000000 }]])
  assert.deepEqual(words.last(14, 1).words.map((w) => w.word), ['一つ', '二つ', '三つ'])
  assert.equal(words.last(14, 1).known, 10)
  assert.equal(made().added, before)
  assert.match((await words.undoAdd(14, 1, '二つ')).error, /wasn't just added/) // nothing left to undo
  assert.equal(asked.length, 1)
  assert.equal((await words.add(14, 1, '二つ', '', null)).ok, true) // and it can be added again
})

test("+'s Undo waits for the card to be made", async () => {
  let finished = false
  let when = null
  answers['/words'] = () => counted('約束')
  answers['/word-card'] = async (b) => { await later(150); finished = true; return { note: 5, word: b.word, deck: 'Made up' } }
  answers['/word-card-undo'] = (b) => { when = finished; return { note: b.note, removed: true } }
  await words.fresh(15, 1, { linesFor })
  const [added, undone] = await Promise.all([words.add(15, 1, '約束', '', null), words.undoAdd(15, 1, '約束')])
  assert.deepEqual([added.ok, undone.ok, when], [true, true, true])
  assert.deepEqual(words.last(15, 1).words.map((w) => w.word), ['約束'])
})

test("+'s Undo too old, refused or closed: the word stays added, and Undo works afterwards", async () => {
  answers['/words'] = () => counted('約束', '忘れる')
  answers['/word-card'] = (b) => ({ note: 6, word: b.word, deck: 'Made up' })
  await words.fresh(16, 1, { linesFor })
  await words.add(16, 1, '約束', '', null)
  const before = made().added
  const stays = () => {
    assert.deepEqual(words.last(16, 1).words.map((w) => w.word), ['忘れる'])
    assert.deepEqual([words.last(16, 1).known, made().added], [11, before])
  }
  assert.equal((await words.undoAdd(16, 1, '約束')).old, true)
  stays()
  answers['/word-card-undo'] = () => ({ error: "Can't reach Anki. Please open it and try again." })
  assert.match((await words.undoAdd(16, 1, '約束')).error, /Can't reach Anki/)
  stays()
  await shut()
  assert.equal((await words.undoAdd(16, 1, '約束')).closed, true)
  stays()
  await listen(port)
  answers['/word-card-undo'] = (b) => ({ note: b.note, removed: true })
  assert.equal((await words.undoAdd(16, 1, '約束')).ok, true)
  assert.deepEqual(words.last(16, 1).words.map((w) => w.word), ['約束', '忘れる'])
  assert.equal(made().added, before - 1)
})

test("+'s Undo holds when a count is under way, or came in since", async () => {
  answers['/words'] = () => counted('約束', '忘れる')
  answers['/word-card'] = (b) => ({ note: 7, word: b.word, deck: 'Made up' })
  answers['/word-card-undo'] = (b) => ({ note: b.note, removed: true })
  await words.fresh(17, 1, { linesFor })
  await words.add(17, 1, '約束', '', null)
  // Counted while the card was in Anki.
  answers['/words'] = async () => { await later(200); return { total: 12, known: 11, words: [word('忘れる')] } }
  const counting = words.fresh(17, 1, { linesFor })
  await later(50)
  await words.undoAdd(17, 1, '約束')
  const { count } = await counting
  assert.deepEqual([count.known, count.words.map((w) => w.word)], [10, ['約束', '忘れる']])
  await words.add(17, 1, '約束', '', null)
  await words.fresh(17, 1, { linesFor })
  assert.deepEqual((await words.undoAdd(17, 1, '約束')).count, { total: 12, known: 10 })
  assert.deepEqual(words.last(17, 1).words.map((w) => w.word), ['約束', '忘れる'])
})

const film = path.join(scratch, 'episode.mkv')
execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24', '-f', 'lavfi', '-i', 'sine', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', film], { windowsHide: true })
const openVideo = (more = {}) => ({
  key: 'job', input: film, info: player.probe(film), have: async (parts) => parts.map(() => true),
  // The player moved the line to 8 s; the count still says 1 s.
  cues: { ja: [{ start: 8, end: 9.5, text: '（夢子）約束を\n忘れないで' }], en: [{ start: 8, end: 9.4, text: "Don't forget\nthe promise." }] },
  ...more,
})

test('+ with the video open sends the picture, sound and English of the line, and closing can wait for them', async () => {
  answers['/words'] = () => counted(word('忘れる', { text: '約束を忘れないで' }))
  answers['/word-card'] = (b) => ({ note: 1, word: b.word, deck: 'Made up' })
  await words.fresh(12, 1, { linesFor })
  assert.equal(words.cutting('job'), null)
  const adding = words.add(12, 1, '忘れる', '', openVideo())
  assert.ok(words.cutting('job')) // at once: closing the video straight after pressing + must see it
  await words.cutting('job')
  assert.equal((await adding).pictured, true)
  assert.equal(words.cutting('job'), null)
  const sent = asked.at(-1)[1]
  assert.equal(Buffer.from(sent.picture, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff') // a JPEG
  assert.ok(Buffer.from(sent.audio, 'base64').length > 5000)
  assert.equal(sent.english, "Don't forget the promise.")
})

test('+ falls back to word and sentence: not downloaded yet, no such line, or a video that fails', async () => {
  answers['/words'] = () => counted(word('一つ', { text: '約束を忘れないで' }), word('二つ', { text: '約束を忘れないで' }), word('三つ', { text: '約束を忘れないで' }))
  answers['/word-card'] = (b) => ({ note: 1, word: b.word, deck: 'Made up' })
  await words.fresh(13, 1, { linesFor })
  const pictured = async (w, video) => (await words.add(13, 1, w, '', video)).pictured
  assert.equal(await pictured('一つ', openVideo({ have: async () => [false] })), false)
  assert.equal(await pictured('二つ', openVideo({ cues: { ja: [{ start: 1, end: 2, text: '別の話' }], en: [] } })), false)
  assert.equal(await pictured('三つ', openVideo({ info: Promise.reject(new Error('gone')) })), false)
  assert.ok(asked.filter(([p]) => p === '/word-card').every(([, b]) => !('picture' in b) && !('audio' in b)))
})

test('a clip never runs into the lines either side', () => {
  const cues = [{ start: 1, end: 4.9 }, { start: 5, end: 6 }, { start: 6.2, end: 8 }]
  const span = words.clipSpan(cues, cues[1])
  assert.equal(span.start, 4.9)
  assert.ok(Math.abs(span.end - 6.15) < 0.001)
  assert.equal(words.clipSpan([{ start: 0.1, end: 1 }], { start: 0.1, end: 1 }).start, 0)
})
