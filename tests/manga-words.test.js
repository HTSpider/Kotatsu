// The words of a manga chapter (server/mangawords.js), against a made-up Anki Card Miner and made-up pages. Never a manga
// site, and never the real miner.
import { test as nodeTest, mock, beforeEach, after } from 'node:test'
import { Worker } from 'node:worker_threads'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { scratch } from './helpers.js'

// Whatever goes wrong, this ends: each test has a limit, and a loop that never lets go is ended from another thread.
new Worker('setTimeout(() => process.kill(process.pid, "SIGKILL"), 45000)', { eval: true }).unref()
const test = (name, ...rest) => nodeTest(name, { timeout: 8000, ...(rest.length > 1 ? rest[0] : {}) }, rest.at(-1))

const asked = [] // [path, body]
let answers = {}
let touched = 0
let hungUp = 0 // requests Kotatsu dropped before they were answered
const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  asked.push([req.url, body])
  res.on('close', () => { if (!res.writableFinished) hungUp++ })
  const answer = answers[req.url]
  if (!answer) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<html>404</html>') } // as an older one does
  const said = await answer(body)
  if (said === 'hang up') return res.destroy()
  const reply = said === 'rubbish' ? '<not json' : JSON.stringify(said)
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(reply)
})
server.on('connection', () => { touched++ })
const listen = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
const shut = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
await listen(0)
const { port } = server.address()
process.env.KOTATSU_MINER = `http://127.0.0.1:${port}`
// Finding real pages needs the sites and the torrent engine: manga-pages.test.js covers that.
const real = () => { throw new Error('No real pages here.') }
mock.module(new URL('../server/chapterpages.js', import.meta.url).href, { namedExports: { chapterPages: real, pagePicture: real, howMany: (pages) => pages.files.length, volumeChapters: () => [], volumeOf: () => undefined } })
const { settings } = await import('../server/store.js')
const words = await import('../server/words.js')
const player = await import('../server/player.js')
const mangawords = await import('../server/mangawords.js')
const { textOf } = await import('../server/mangatext.js')
after(() => (server.listening ? shut() : null))

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what) {
  for (let i = 0; i < 400 && !what(); i++) await later(5)
  assert.ok(what(), `never happened: ${what}`)
}
const firstAsked = () => until(() => asked.length)
const NOTHING = { count: null, add: false, mark: false }
const bubble = (text, box = [0.6, 0.1, 0.8, 0.3]) => ({ box, text })
const SAID = { p0: [bubble('約束を…\n忘れないで！？'), bubble('コーヒー')], p1: [], p2: [bubble('学校だー')] }

// Three made-up pages, each only its own name, and what looking at them took.
let looked = []
let full = false
const made = (more = {}) => ({
  findPages: async (id, chapter) => { looked.push(`find ${chapter}`); return { files: ['p0', 'p1', 'p2'] } },
  picture: async (pages, at) => { looked.push(pages.files[at]); return Buffer.from(pages.files[at]) },
  screen: () => ({ full: async () => full, stop: () => { looked.push('stopped') } }),
  pause: 20,
  listOf: async () => null,
  ...more,
})
const pageOf = (body) => Buffer.from(body.picture, 'base64').toString()
const paths = () => asked.map(([p]) => p)
const NEW = ['忘れる', '学校'] // unknown to the made-up miner, which gives back each word's line as /words does
const SURFACE = { 忘れる: '忘れない', 学校: '学校' }
beforeEach(() => {
  asked.length = 0
  looked = []
  touched = hungUp = 0
  full = false
  settings.japaneseWords = true
  answers = {
    '/manga-read': (b) => ({ bubbles: SAID[pageOf(b)] }),
    '/words': ({ lines }) => {
      const list = NEW.flatMap((w) => { const l = lines.find((x) => x.text.includes(SURFACE[w])); return l ? [{ word: w, reading: w, meaning: 'meaning', count: 1, surface: SURFACE[w], ...l }] : [] })
      return { total: list.length + 1, known: 1, words: list }
    },
    '/word-known': (b) => ({ ...b, changed: true }),
    '/word-card': (b) => ({ note: 1, word: b.word, deck: 'Made up' }),
    '/word-card-undo': (b) => ({ note: b.note, removed: true }),
  }
})

test('a chapter: read a page at a time, counted once, and answered in the shape an episode has, with about', async () => {
  let most = 0
  let active = 0
  const read = answers['/manga-read']
  answers['/manga-read'] = async (b) => { most = Math.max(most, ++active); await later(20); active--; return read(b) }
  const seen = []
  const watch = setInterval(() => { const p = mangawords.progress(1, 83.5); if (p) seen.push(`${p.page}/${p.of}`) }, 5)
  const reply = await mangawords.count(1, 83.5, made())
  clearInterval(watch)
  assert.deepEqual([reply.add, reply.mark, reply.count.total, reply.count.known, reply.count.about], [true, true, 3, 1, true])
  assert.deepEqual(reply.count.words.map((w) => [w.word, w.start]), [['忘れる', 0], ['学校', 2]])
  assert.deepEqual(paths(), ['/manga-read', '/manga-read', '/manga-read', '/words'])
  assert.deepEqual(asked.at(-1)[1].lines, [{ text: '約束を 忘れないで', start: 0, end: 0 }, { text: 'コーヒー', start: 1, end: 1 }, { text: '学校だ', start: 2, end: 2 }])
  assert.equal(most, 1)
  assert.deepEqual([...new Set(seen)], ['0/3', '1/3', '2/3'])
  assert.equal(mangawords.progress(1, 83.5), null)
  assert.equal(looked.at(-1), 'stopped') // the screen is only watched while reading
})

test('83.5 has its own files, apart from 83 and 84, and its words count as coming back later', async () => {
  const names = fs.readdirSync(path.join(scratch, 'words')).filter((n) => n.startsWith('1-')).sort()
  assert.deepEqual(names, ['1-83.5.json', '1-83.5.text.json'])
  assert.deepEqual([words.last(1, 83), words.last(1, '83.5').total, textOf(1, 84)], [null, 3, null])
  answers['/words'] = () => ({ total: 3, known: 1, words: ['一つ', '学校'].map((w) => ({ word: w, reading: w, meaning: '', count: 1, surface: w, text: w, start: 0, end: 0 })) })
  assert.deepEqual((await mangawords.count(1, 83, made())).count.words.map((w) => w.word), ['学校', '一つ'])
})

test('counted again: from the saved text, with no page found, opened or read', async () => {
  const reply = await mangawords.count(1, 83.5, made())
  assert.equal(reply.count.total, 3)
  assert.deepEqual([paths(), looked], [['/words'], []])
})

test('switched off: refused, with nothing asked of the miner, no pages looked for, and the screen not watched', async () => {
  for (const value of [false, undefined, null, 'true', 1]) {
    settings.japaneseWords = value
    assert.deepEqual(await mangawords.count(2, 1, made()), NOTHING)
    assert.deepEqual(await mangawords.count(1, 83.5, made()), NOTHING) // one with its text saved too
  }
  assert.deepEqual([asked, looked, touched], [[], [], 0])
})

test('switched off part-way: the page being read is the last', async () => {
  answers['/manga-read'] = async () => { settings.japaneseWords = false; return { bubbles: [] } }
  assert.deepEqual(await mangawords.count(3, 1, made()), NOTHING)
  assert.deepEqual(paths(), ['/manga-read'])
})

test('leaving drops the page being read straight away and keeps the ones before it; coming back carries on from there', async () => {
  const left = new AbortController()
  const read = answers['/manga-read']
  answers['/manga-read'] = async (b) => { if (pageOf(b) === 'p1') await later(1000); return read(b) }
  const first = mangawords.count(4, 1, made({ signal: left.signal }))
  await until(() => asked.length === 2)
  const began = Date.now()
  left.abort()
  assert.equal(await first, null)
  await until(() => hungUp === 1)
  assert.ok(Date.now() - began < 500, 'it was waited for')
  answers['/manga-read'] = read
  asked.shift() // p0, which was kept
  assert.deepEqual(paths(), ['/manga-read'])
  assert.equal(textOf(4, 1).pages.length, 1)
  assert.equal(mangawords.lines(4, 1), null) // half a chapter is never counted
  assert.equal((await mangawords.count(4, 1, made())).count.total, 3)
  assert.deepEqual(asked.filter(([p]) => p === '/manga-read').map(([, b]) => pageOf(b)), ['p1', 'p1', 'p2'])
})

test('something goes full screen while a page is read: that page is dropped straight away, and read again afterwards', async () => {
  const read = answers['/manga-read']
  answers['/manga-read'] = async (b) => { await later(1000); return read(b) }
  const reply = mangawords.count(31, 1, made())
  await firstAsked()
  full = true
  await until(() => hungUp === 1 && mangawords.progress(31, 1)?.waiting)
  assert.equal(textOf(31, 1), null)
  await later(100)
  assert.equal(asked.length, 1) // nothing more while it's full screen
  answers['/manga-read'] = read
  full = false
  assert.equal((await reply).count.total, 3)
  assert.deepEqual(asked.filter(([p]) => p === '/manga-read').map(([, b]) => pageOf(b)), ['p0', 'p0', 'p1', 'p2'])
})

test('left and asked for again straight away: whoever is there now still gets the count', async () => {
  const left = new AbortController()
  const read = answers['/manga-read']
  answers['/manga-read'] = async (b) => { await later(40); return read(b) }
  const first = mangawords.count(5, 1, made({ signal: left.signal }))
  await firstAsked()
  left.abort()
  const second = mangawords.count(5, 1, made({ signal: new AbortController().signal }))
  assert.equal((await second).count.total, 3)
  await first
  assert.equal(asked.filter(([p]) => p === '/manga-read').length, 3)
})

test('something full screen: no page is read until it is gone, it says so, and leaving meanwhile ends it', async () => {
  full = true
  const reply = mangawords.count(6, 1, made())
  await later(100)
  assert.deepEqual([asked, mangawords.progress(6, 1)], [[], { page: 0, of: 3, waiting: true, loading: false }])
  full = false
  assert.equal((await reply).count.total, 3)
  full = true
  asked.length = 0
  const left = new AbortController()
  const other = mangawords.count(6, 2, made({ signal: left.signal }))
  await later(60)
  left.abort()
  assert.equal(await other, null)
  assert.deepEqual([asked, mangawords.progress(6, 2)], [[], null])
})

test("a miner without the request, closed, or failing, pages that won't open, or a screen that can't be read: said once, not tried again", async () => {
  const why = async (chapter, more) => { const r = await mangawords.count(7, chapter, made(more)); return [r.unavailable, r.count, r.add, r.mark] }
  const is = (w) => [w, null, false, false]
  delete answers['/manga-read']
  assert.deepEqual(await why(1), is('old'))
  assert.equal(asked.length, 1)
  for (const bad of [{ error: 'No reader.' }, {}, null]) {
    asked.length = 0
    answers['/manga-read'] = () => bad
    assert.deepEqual(await why(1), is('error'))
    assert.equal(asked.length, 1)
  }
  asked.length = 0
  assert.deepEqual(await why(2, { findPages: async () => null }), is('pages'))
  assert.deepEqual(await why(2, { findPages: async () => { throw new Error('gone') } }), is('pages'))
  assert.deepEqual(await why(2, { picture: async () => { throw new Error('gone') } }), is('pages'))
  assert.deepEqual(await why(2, { screen: () => ({ full: async () => { throw new Error('?') }, stop() {} }) }), is('screen'))
  assert.equal(asked.length, 0)
  await shut()
  looked = []
  assert.deepEqual(await why(3), is('closed'))
  assert.deepEqual(looked, []) // closed: no site is asked for pages either
  await listen(port)
})

test('a miner that fails, hangs up, takes too long or answers rubbish halfway: it ends, the pages read are kept, and the next count carries on', async () => {
  const read = answers['/manga-read']
  let chapter = 10
  for (const [bad, why] of [[() => ({ error: 'No.' }), 'error'], [() => 'hang up', 'error'], [() => 'rubbish', 'error'], [async () => { await later(400); return { bubbles: [] } }, 'error']]) {
    chapter++
    asked.length = 0
    answers['/manga-read'] = (b) => (pageOf(b) === 'p1' ? bad() : read(b))
    const reply = await mangawords.count(7, chapter, made({ limit: 200 }))
    assert.deepEqual([reply.unavailable, reply.count, reply.add], [why, null, false])
    assert.equal(asked.length, 2) // not asked again
    assert.equal(textOf(7, chapter).pages.length, 1)
    assert.equal(mangawords.progress(7, chapter), null)
    asked.length = 0
    answers['/manga-read'] = read
    assert.equal((await mangawords.count(7, chapter, made())).count.total, 3)
    assert.deepEqual(asked.filter(([p]) => p === '/manga-read').map(([, b]) => pageOf(b)), ['p1', 'p2'])
  }
})

// ----- What the page asks (ask) -----

test('a count longer than any one ask: each is answered in good time, and says what is new', async () => {
  const read = answers['/manga-read']
  answers['/manga-read'] = async (b) => { await later(250); return read(b) }
  let seen = ''
  let longest = 0
  const pages = new Set()
  let answer
  for (let i = 0; i < 60; i++) {
    const began = Date.now()
    answer = await mangawords.ask(40, 1, { ...made(), seen, hold: 100 })
    longest = Math.max(longest, Date.now() - began)
    if (answer.reply) break
    pages.add(answer.page)
    seen = answer.seen
  }
  assert.equal(answer.reply.count.total, 3)
  assert.ok(longest < 240, `${longest} ms`)
  assert.deepEqual([...pages], [0, 1, 2, 3])
  assert.equal(asked.filter(([p]) => p === '/manga-read').length, 3) // joined, never started twice
})

test('the count goes on through a short gap between asks, and stops once they stop, or at once on Stop', async () => {
  answers['/manga-read'] = async () => { await later(3000); return { bubbles: [] } }
  const options = { ...made(), hold: 20, silence: 200 }
  await mangawords.ask(41, 1, options)
  await firstAsked()
  await later(100)
  await mangawords.ask(41, 1, options)
  await later(100)
  assert.equal(hungUp, 0)
  const began = Date.now()
  await until(() => hungUp === 1)
  assert.ok(Date.now() - began < 600)
  await mangawords.ask(41, 1, { ...options, silence: 5000 })
  await until(() => asked.length === 2)
  mangawords.stopCount(41, 1)
  await until(() => hungUp === 2)
  assert.equal(textOf(41, 1), null)
})

test('a reason is told once: asked again, it counts again', async () => {
  const last = async () => { for (let i = 0, seen = ''; i < 50; i++) { const a = await mangawords.ask(42, 1, { ...made(), seen }); if (a.reply) return a.reply; seen = a.seen } }
  const read = answers['/manga-read']
  answers['/manga-read'] = () => ({ error: 'x', code: 'failed' })
  assert.equal((await last()).unavailable, 'error')
  answers['/manga-read'] = read
  assert.equal((await last()).count.total, 3)
})

// ----- Why Anki Card Miner couldn't read a page -----

test('still getting ready: it says so, waits and goes on; but not for ever', async () => {
  const read = answers['/manga-read']
  let times = 0
  const seen = []
  answers['/manga-read'] = (b) => (++times < 4 ? { error: 'Still getting ready.', code: 'loading' } : read(b))
  assert.equal((await mangawords.count(43, 1, made({ change: (s) => seen.push(s.loading) }))).count.total, 3)
  assert.ok(seen.includes(true) && seen.at(-1) === false)
  answers['/manga-read'] = () => ({ error: 'Still getting ready.', code: 'loading' })
  assert.equal((await mangawords.count(43, 2, made({ getReady: 100 }))).unavailable, 'loading')
})

test('one page that cannot be read is left out, and the count says so; two in a short chapter are too many', async () => {
  const read = answers['/manga-read']
  answers['/manga-read'] = (b) => (pageOf(b) === 'p1' ? { error: 'Too big.', code: 'big' } : read(b))
  const reply = await mangawords.count(44, 1, made())
  assert.deepEqual([reply.count.total, reply.count.missed, words.last(44, 1).missed], [3, 1, 1])
  assert.deepEqual(reply.count.words.map((w) => w.start), [0, 2]) // each word still finds its own bubble
  await words.add(44, 1, '学校', '', null)
  assert.equal(asked.at(-1)[1].text, '学校だー')
  asked.length = 0
  answers['/manga-read'] = (b) => (pageOf(b) === 'p2' ? read(b) : { error: 'Slow.', code: 'slow' })
  const many = await mangawords.count(44, 2, made())
  assert.deepEqual([many.unavailable, many.count, asked.length], ['missed', null, 2])
  answers['/manga-read'] = read
  assert.equal((await mangawords.count(44, 2, made())).count.missed, undefined) // asked for again: those pages are tried again
})

test('what it reads with is missing: said at once, with no other page tried', async () => {
  for (const code of ['reader', 'windows']) {
    asked.length = 0
    answers['/manga-read'] = () => ({ error: 'x', code })
    assert.equal((await mangawords.count(45, 1, made())).unavailable, code)
    assert.equal(asked.length, 1)
  }
})

test('"Open Anki" only when it is Anki that is closed', async () => {
  answers['/words'] = () => ({ error: 'Anki Card Miner took too long to answer.' })
  assert.equal((await mangawords.count(46, 1, made())).unavailable, 'error')
  answers['/words'] = () => ({ error: "Can't reach Anki. Please open it and try again." })
  assert.equal((await mangawords.count(46, 1, made())).unavailable, 'anki')
})

test('drawn-out sounds go, and a long mark inside a word stays', () => {
  const cases = { らーめん: 'らーめん', 'らーめん食べたーい！': 'らーめん食べたーい', 学校だー: '学校だ', 'コーヒー…': 'コーヒー', 'うわーーーっ': 'うわーっ', 'キャーーー！！': 'キャ', 'すごーーい': 'すごーい', '行くよー、待って': '行くよ 、待って' }
  for (const [said, counted] of Object.entries(cases)) assert.equal(mangawords.plain(said), counted, said)
})

test("read but not counted: no speech in it, or Anki isn't ready; the pages aren't read again", async () => {
  answers['/manga-read'] = () => ({ bubbles: [] })
  const empty = await mangawords.count(30, 1, made())
  assert.deepEqual([empty.unavailable, empty.count, paths().includes('/words')], ['none', null, false])
  const read = (b) => ({ bubbles: SAID[pageOf(b)] })
  const count = answers['/words']
  Object.assign(answers, { '/manga-read': read, '/words': () => ({ error: "Can't reach Anki. Please open it and try again." }) })
  assert.equal((await mangawords.count(30, 2, made())).unavailable, 'anki')
  asked.length = 0
  answers['/words'] = count
  assert.equal((await mangawords.count(30, 2, made())).count.total, 3)
  assert.deepEqual(paths(), ['/words'])
})

test('odd answers from the miner: a bubble without text or a proper box is left out', async () => {
  answers['/manga-read'] = (b) => ({ bubbles: pageOf(b) === 'p0' ? [bubble('  '), bubble('一', [0.5, 0.5, 0.5, 0.6]), bubble('二', [0, 0, 1.2, 1]), { text: '三' }, null, bubble('学校')] : [] })
  await mangawords.count(8, 1, made())
  assert.deepEqual(textOf(8, 1).pages, [[bubble('学校')], [], []])
})

test('the tick and its Undo work on a chapter, and the numbers still say about', async () => {
  await mangawords.count(9, 83.5, made())
  assert.deepEqual((await words.mark(9, 83.5, '学校', true)).count, { total: 3, known: 2, about: true })
  assert.deepEqual((await words.mark(9, '83.5', '学校', false)).count, { total: 3, known: 1, about: true })
  assert.deepEqual(words.last(9, 83.5).words.map((w) => w.word), ['忘れる', '学校'])
})

// A white page with a black bubble where SAID puts it: right of the middle, near the top.
const white = path.join(scratch, 'page.png')
execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=1000x1500', '-vf', 'drawbox=x=600:y=150:w=200:h=300:color=black:t=fill', '-frames:v', '1', white], { windowsHide: true })
const jpeg = path.join(scratch, 'cut.jpg')
// How many pixels it has, and how light its corner is.
function seen(base64) {
  fs.writeFileSync(jpeg, Buffer.from(base64, 'base64'))
  const grey = execFileSync(ffmpeg, ['-v', 'error', '-i', jpeg, '-vf', 'format=gray', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, maxBuffer: 64e6 })
  return { size: grey.length, corner: grey[0] }
}

test('+ on a chapter: sent as manga with the bubble as written and its picture; Undo takes it back', async () => {
  await mangawords.count(10, 83.5, made())
  const real = made({ picture: async () => fs.readFileSync(white) })
  const added = await words.add(10, 83.5, '忘れる', 'Made up manga', mangawords.still(10, 83.5, '忘れる', real))
  assert.deepEqual(added, { ok: true, note: 1, pictured: true, count: { total: 3, known: 2, about: true } })
  const { picture, ...sent } = asked.at(-1)[1]
  assert.deepEqual(sent, { word: '忘れる', reading: '忘れる', surface: '忘れない', text: '約束を…忘れないで！？', title: 'Made up manga', mediaId: 10, source: 'manga' })
  assert.equal(Buffer.from(picture, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff')
  // The bubble is 0.2 each way, so 0.12 more on every side but the top, which stops at the page's edge.
  assert.deepEqual(mangawords.around([0.6, 0.1, 0.8, 0.3]).map((n) => Number(n.toFixed(2))), [0.48, 0, 0.92, 0.42])
  const { size, corner } = seen(picture)
  assert.ok(Math.abs(size - 440 * 630) < 3000, `${size}`)
  assert.ok(corner > 200) // panel round it, not only the bubble
  assert.deepEqual((await words.undoAdd(10, 83.5, '忘れる')).count, { total: 3, known: 1, about: true })
})

test("+ still makes a card when the page can't be opened, or the pages are no longer the ones that were read", async () => {
  await mangawords.count(11, 1, made())
  const gone = made({ findPages: async () => { throw new Error('gone') } })
  assert.equal((await words.add(11, 1, '忘れる', '', mangawords.still(11, 1, '忘れる', gone))).pictured, false)
  const others = made({ findPages: async () => ({ files: ['x'] }) })
  assert.equal((await words.add(11, 1, '学校', '', mangawords.still(11, 1, '学校', others))).pictured, false)
  assert.ok(asked.filter(([p]) => p === '/word-card').every(([, b]) => b.source === 'manga' && !('picture' in b)))
  assert.equal(mangawords.still(12, 1, '学校'), null) // never read: nothing to cut
})

test('a big page is made smaller for a card, and a picture that is broken gives none', async () => {
  const size = seen(await player.cropPicture(fs.readFileSync(white), [0, 0, 1, 1])).size
  assert.ok(Math.abs(size - 533 * 800) < 3000, `${size}`)
  assert.equal(await player.cropPicture(Buffer.from('not a picture'), [0, 0, 1, 1]), null)
})

test("an episode's answer is as it was: no about, and no source on its card", async () => {
  const reply = await words.fresh(20, 1, { linesFor: async () => [{ text: '学校です', start: 1, end: 2 }] })
  assert.deepEqual(Object.keys(reply.count), ['total', 'known', 'words'])
  const added = await words.add(20, 1, '学校', 'Show', null)
  assert.deepEqual(added.count, { total: 2, known: 2 })
  assert.equal('source' in asked.at(-1)[1], false)
})
