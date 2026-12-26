// Why an episode has no count, and opening Anki Card Miner from there. The miner and the websites are made up, and the
// program that would be started is always a stand-in: the real one is never looked for or opened.
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { scratch } from './helpers.js'

let answer = () => ({})
let asked = 0
const server = http.createServer(async (req, res) => {
  for await (const chunk of req) void chunk
  asked++
  const reply = answer()
  res.writeHead(reply ? 200 : 404)
  res.end(typeof reply === 'string' ? reply : JSON.stringify(reply || ''))
})
const listen = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
const shut = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
await listen(0)
const { port } = server.address()
process.env.KOTATSU_MINER = `http://127.0.0.1:${port}`
const words = await import('../server/words.js')
const miner = await import('../server/miner.js')
const jimaku = await import('../server/jimaku.js')
const { settings } = await import('../server/store.js')
settings.japaneseWords = true
after(() => (server.listening ? shut() : null))
beforeEach(() => { asked = 0 })

const linesFor = async () => [{ text: '約束', start: 1, end: 2 }]
const counted = { total: 2, known: 1, words: [{ word: '約束', reading: '', meaning: '', surface: '約束', text: '約束' }] }

test('each reason is told apart, and the last count stays beside it', async () => {
  const why = async (episode, more = {}) => { const r = await words.fresh(60, episode, { linesFor, ...more }); return [r.unavailable, r.count?.total ?? null] }
  answer = () => counted
  assert.deepEqual(await why(1), [undefined, 2])
  assert.deepEqual(await why(2, { linesFor: async () => [] }), ['empty', null])
  answer = () => ({ error: "Can't reach Anki. Please open it and try again." })
  assert.deepEqual([await why(1), await why(2)], [['anki', 2], ['anki', null]])
  answer = () => ({ error: 'Something else.' })
  assert.deepEqual(await why(2), ['error', null])
  answer = () => '{"total": 4' // open, but broken: not called closed, or it would be asked over and over
  assert.deepEqual(await why(2), ['error', null])
  answer = () => null
  assert.deepEqual(await why(2), ['old', null])
  await shut()
  asked = 0
  const began = Date.now()
  assert.deepEqual([await why(1), await why(2)], [['closed', 2], ['closed', null]])
  assert.ok(Date.now() - began < 1500) // known at once, not after Windows' 2 seconds
  await listen(port)
  await assert.rejects(words.fresh(60, 3, { linesFor: async () => { throw Object.assign(new Error('no'), { why: 'site' }) } }), (e) => e.why === 'site')
  assert.equal(asked, 0)
})

test("Jimaku not answering isn't the same as having no subtitles, and it's asked again next time", async () => {
  const real = globalThis.fetch
  after(() => { globalThis.fetch = real })
  const shows = Array.from({ length: 120 }, (_, i) => `<div data-extra="{&#34;anilist_id&#34;:${7001 + i}}"> <a href="/entry/${i + 1}">`).join('')
  let entry = () => new Response('')
  let file = () => new Response('gone', { status: 503 })
  globalThis.fetch = async (url) => (/download/.test(url) ? file() : /entry/.test(url) ? entry() : new Response(shows))
  assert.deepEqual([await jimaku.cuesFor(7001, 1), jimaku.didntAnswer(7001, 1)], [[], false]) // a show with nothing
  entry = () => { throw new TypeError('fetch failed') }
  assert.deepEqual([await jimaku.cuesFor(7002, 1), jimaku.didntAnswer(7002, 1)], [[], true])
  entry = () => new Response('<a href="/entry/2/download/Show - 01.srt">')
  assert.deepEqual([await jimaku.cuesFor(7002, 1), jimaku.didntAnswer(7002, 1)], [[], true])
  file = () => new Response(Array.from({ length: 25 }, (_, i) => `${i + 1}\n00:00:${String(i + 10)},000 --> 00:00:${String(i + 10)},900\n約束${i}\n`).join('\n'))
  assert.equal((await jimaku.cuesFor(7002, 1)).length, 25)
  assert.equal(jimaku.didntAnswer(7002, 1), false)
  assert.deepEqual([await jimaku.cuesFor(7002, 2), jimaku.didntAnswer(7002, 2)], [[], false]) // another episode of it has none
})

test('the program is found by its Start menu shortcut, only while what it points at is there', () => {
  const at = (folder) => path.join(scratch, folder, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  const program = path.join(scratch, 'miner.exe')
  assert.equal(miner.findLink([path.join(scratch, 'mine'), undefined], () => program), null)
  fs.mkdirSync(at('mine'), { recursive: true })
  const link = path.join(at('mine'), 'Anki Card Miner.lnk')
  fs.writeFileSync(link, '')
  assert.equal(miner.findLink([path.join(scratch, 'mine')], () => program), null) // moved or taken off
  fs.writeFileSync(program, '')
  assert.equal(miner.findLink([undefined, path.join(scratch, 'mine')], () => program), link)
  assert.equal(miner.findLink([path.join(scratch, 'mine')], () => { throw new Error('not a shortcut') }), null)
  assert.equal(miner.program.find(), null) // and never the real one in a test
})

test('Open starts it once however often it is pressed, not when it is open, and says so when it is not there', async () => {
  const started = []
  miner.program.start = async (link) => { started.push(link) }
  assert.deepEqual(await miner.openProgram(), { open: true })
  await shut()
  miner.program.find = () => null
  assert.match((await miner.openProgram()).error, /wasn't found/)
  miner.program.find = () => 'made-up.lnk'
  miner.program.start = async () => { throw new Error('refused') }
  assert.match((await miner.openProgram()).error, /couldn't be opened/)
  miner.program.start = async (link) => { started.push(link) }
  assert.deepEqual(await Promise.all([miner.openProgram(), miner.openProgram(), miner.openProgram()]), [{ open: false }, { open: false }, { open: false }])
  assert.deepEqual(started, ['made-up.lnk'])
})
