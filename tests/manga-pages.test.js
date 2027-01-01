// The reader's pages request, on Kotatsu's own server: from a volume, a downloaded chapter, the manga's site, the next site
// when that one fails, and none. Every website is made up; anything else is refused.
import { test as nodeTest, mock, after } from 'node:test'
import { Worker } from 'node:worker_threads'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Whatever goes wrong, this ends: each test has a limit, and a loop that never lets go is ended from another thread.
new Worker('setTimeout(() => process.kill(process.pid, "SIGKILL"), 45000)', { eval: true }).unref()
const test = (name, ...rest) => nodeTest(name, { timeout: 8000, ...(rest.length > 1 ? rest[0] : {}) }, rest.at(-1))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-pages-'))
const engine = { on() {}, postMessage() {}, kill() {} }
mock.module('electron', { namedExports: {
  app: { getPath: () => scratch, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() },
  shell: {}, session: {}, BrowserWindow: class {}, Notification: class {}, utilityProcess: { fork: () => engine }, MessageChannelMain: class {},
} })
process.env.KOTATSU_NO_WINDOW = '1'
delete process.env.KOTATSU_PHONE_PORT
delete process.env.KOTATSU_PORT

// On this PC: a volume holding chapters 1 and 2.5, and downloaded chapters 2.5 and 83.5.
const pictures = (folder, names) => { fs.mkdirSync(folder, { recursive: true }); return names.map((n) => { const f = path.join(folder, n); fs.writeFileSync(f, Buffer.alloc(9000)); return f }) }
const volume = pictures(path.join(scratch, 'volume'), ['1.jpg', '2.jpg', '10.jpg'])
const two = pictures(path.join(scratch, 'two'), ['001.jpg'])
const later = pictures(path.join(scratch, 'later'), ['001.jpg', '002.png'])
const save = (name, value) => fs.writeFileSync(path.join(scratch, name), JSON.stringify(value))
save('manga-raws.json', { 5: { 1: path.join(scratch, 'volume') } })
save('raw-chapters.json', { 5: { 1: { volume: 1, from: 1, to: 2 }, 2.5: { volume: 1, from: 3, to: 3 } } })
save('manga-library.json', { ja5: { 2.5: path.join(scratch, 'two'), 83.5: path.join(scratch, 'later') }, 5: { 7: path.join(scratch, 'two') } })

const realFetch = globalThis.fetch
const media = { id: 6, type: 'MANGA', format: 'MANGA', title: { userPreferred: 'Made up', romaji: 'Made up', english: 'Made up' }, coverImage: {}, synonyms: [], genres: [], tags: [] }
globalThis.fetch = async (url, options) => {
  const host = new URL(url).hostname
  if (host === '127.0.0.1') return realFetch(url, options)
  if (/anilist/.test(host) && String(options?.body).includes('"id":6')) return new Response(JSON.stringify({ data: { Media: media } }), { headers: { 'Content-Type': 'application/json' } })
  throw new Error('No websites here.')
}
// The made-up Anki Card Miner.
let touched = 0
let slow = 0
let hungUp = 0
const asked = []
const miner = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  asked.push(req.url)
  res.on('close', () => { if (!res.writableFinished) hungUp++ })
  if (req.url === '/manga-read') await new Promise((resolve) => setTimeout(resolve, slow))
  const { lines } = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  res.end(JSON.stringify(req.url === '/manga-read' ? { bubbles: [{ box: [0.1, 0.1, 0.3, 0.3], text: '学校へ行く' }] }
    : req.url === '/words' ? { total: 2, known: 1, words: [{ word: '学校', reading: 'がっこう', meaning: 'school', count: 2, surface: '学校', ...lines[0] }] } : {}))
}).on('connection', () => { touched++ })
await new Promise((resolve) => miner.listen(0, '127.0.0.1', resolve))
process.env.KOTATSU_MINER = `http://127.0.0.1:${miner.address().port}`

const from = (name) => import(pathToFileURL(path.join(process.cwd(), 'server', name)).href)
const manga = await from('manga.js')
const site = (chapters, pages) => ({ name: 'Made up', search: async () => [{ id: 'm', title: 'Made up' }], chapters: async () => chapters, pages })
for (const key of Object.keys(manga.SOURCES)) Object.assign(manga.SOURCES[key], site([], async () => []))
Object.assign(manga.SOURCES.mangapill, site([{ number: 1, id: 'a' }, { number: 83.5, id: 'b' }], async (id) => { if (id === 'b') throw new Error('down'); return ['https://192.0.2.1/1.jpg?x=1&y=2', 'https://192.0.2.1/2.jpg'] }))
Object.assign(manga.SOURCES.mangabuddy, site([{ number: 83.5, id: 'c' }], async () => ['https://192.0.2.2/1.jpg']))
manga.setMatch('6', 'mangapill', 'm', 'Made up')

const port = await (await from('server.js')).startServer()
after(() => { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }); setTimeout(() => process.exit(), 100) })
const get = async (address) => { const r = await realFetch(`http://127.0.0.1:${port}${address}`); return [r.status, await r.json()] }
const post = async (address, body, signal) => { const r = await realFetch(`http://127.0.0.1:${port}${address}`, { method: 'POST', body: JSON.stringify(body), signal }); return [r.status, await r.json()] }
const file = (kind, files) => [200, { pages: files.map((f) => `/api/${kind}/file?p=${encodeURIComponent(f)}`), local: true }]

test('pages on this PC: from the volume, or the downloaded chapter when there is one, 83.5 included', async () => {
  assert.deepEqual(await get('/api/manga/5/pages?chapter=1&lang=ja'), file('raws', volume.slice(0, 2)))
  assert.deepEqual(await get('/api/manga/5/pages?chapter=2.5&lang=ja'), file('manga', two))
  assert.deepEqual(await get('/api/manga/5/pages?chapter=83.5&lang=ja'), file('manga', later))
  assert.deepEqual(await get('/api/manga/5/pages?chapter=7'), file('manga', two))
  manga.setMatch('ja5', 'volumes', 'volumes', 'Your volumes') // reading by volumes: the volume wins
  assert.deepEqual(await get('/api/manga/5/pages?chapter=2.5&lang=ja'), file('raws', volume.slice(2)))
})

test("pages on a site: the manga's own, then the next site that has it, then the message", async () => {
  const at = (source, u) => `/api/manga/image?s=${source}&u=${encodeURIComponent(u)}`
  assert.deepEqual(await get('/api/manga/6/pages?chapter=1'), [200, {
    pages: [at('mangapill', 'https://192.0.2.1/1.jpg?x=1&y=2'), at('mangapill', 'https://192.0.2.1/2.jpg')], local: false,
    source: { source: 'mangapill', id: 'm', title: 'Made up' },
  }])
  const [status, moved] = await get('/api/manga/6/pages?chapter=83.5')
  assert.deepEqual([status, moved.pages, moved.local, moved.source.source], [200, [at('mangabuddy', 'https://192.0.2.2/1.jpg')], false, 'mangabuddy'])
  assert.deepEqual(await get('/api/manga/6/pages?chapter=999'), [404, { error: 'none of the manga sites could open it right now. Try again in a little while.' }])
})

test('counting words: Japanese only, 83.5 is understood, and switched off it asks nobody', { skip: !fs.existsSync(path.join(process.cwd(), 'server', 'mangawords.js')) }, async () => {
  for (const bad of [{ chapter: 1 }, { chapter: 1, lang: 'en' }, { lang: 'ja' }, { chapter: 'x', lang: 'ja' }, { chapter: -1, lang: 'ja' }]) assert.equal((await post('/api/manga/5/words', bad))[0], 400)
  assert.deepEqual(await post('/api/manga/5/words', { chapter: 83.5, lang: 'ja' }), [200, { reply: { count: null, add: false, mark: false, off: true } }])
  const [status, last] = await get('/api/words/5/83.5')
  assert.deepEqual([status, last.count], [200, null])
  assert.equal(touched, 0)
})

test('switched on: a count started through the web request, dropped at once by leaving, then finished', { skip: !fs.existsSync(path.join(process.cwd(), 'server', 'mangawords.js')) }, async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  await realFetch(`http://127.0.0.1:${port}/api/settings`, { method: 'POST', body: JSON.stringify({ japaneseWords: true }) })
  // The page's own code (renderer/mangawords.js), with its requests going to the real server.
  let shown = 0 // requests open at once
  let most = 0
  mock.module(pathToFileURL(path.join(process.cwd(), 'renderer', 'app.js')).href, { namedExports: { esc: String, toast: () => {}, api: async (address, body, { until } = {}) => {
    most = Math.max(most, ++shown)
    try {
      const r = await realFetch(`http://127.0.0.1:${port}${address}`, body === undefined ? { signal: until } : { method: 'POST', body: JSON.stringify(body), signal: until })
      const data = await r.json()
      if (!r.ok) throw new Error(data.error)
      return data
    } finally { shown-- }
  } } })
  globalThis.window = new EventTarget()
  globalThis.location = { hash: '#/home' }
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: '302px' })
  const { chapterWords } = await import(pathToFileURL(path.join(process.cwd(), 'renderer', 'mangawords.js')).href)
  const line = { dataset: {}, contains: () => false, querySelectorAll: () => [], textContent: '', style: {} }
  const rows = { children: Array.from({ length: 60 }, () => ({ contains: () => false, remove() {} })), addEventListener() {}, insertAdjacentHTML() {} }
  const element = () => ({ hidden: false, innerHTML: '', dataset: {}, classList: { toggle() {}, remove() {} }, querySelector(s) { return s !== '.words-list' ? line : this.innerHTML.includes('words-list') ? rows : null } })
  const [box, button] = [element(), element()]
  const open = () => chapterWords(box, { id: 5, chapter: 83.5, title: 'Made up', label: 'Chapter 83.5', folds: true, button })
  const until = async (what) => { for (let i = 0; i < 500 && !what(); i++) await wait(10); assert.ok(what(), `never happened: ${what}`) }
  slow = 3000
  const first = open()
  await until(() => !button.hidden)
  button.onclick()
  await until(() => line.textContent === 'Counting words, page 1 of 2' && asked.length)
  first.stop() // left for another page
  await until(() => hungUp === 1)
  assert.deepEqual(asked, ['/manga-read'])
  slow = 200
  const second = open()
  await until(() => !button.hidden)
  button.onclick()
  await until(() => /You know about 1 of 2 words/.test(line.textContent))
  assert.deepEqual(asked.slice(0, 4), ['/manga-read', '/manga-read', '/manga-read', '/words'])
  assert.ok(most <= 2, `${most} requests at once`)
  second.stop()
  assert.equal((await get('/api/words/5/83.5'))[1].count.total, 2)
  assert.equal((await get('/api/words/5/83.5/fresh'))[1].count.about, true)
})
