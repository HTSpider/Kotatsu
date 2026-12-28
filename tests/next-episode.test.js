// Continue watching: a show leaves while its next episode isn't out, and comes back by itself with the episode's real
// name. Cinemeta is faked, and the clock is moved on.
import { test, mock, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.KOTATSU_NO_WINDOW = '1'
delete process.env.KOTATSU_PORT
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-test-'))
mock.module('electron', { namedExports: { app: { getPath: () => scratch, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() }, shell: {}, session: {}, utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) }, MessageChannelMain: class {}, BrowserWindow: class {}, Notification: class {} } })

const DAY = 86400000
const realNow = Date.now
let ahead = 0
Date.now = () => realNow() + ahead
const start = realNow()
const TBA = { videoId: 'tt1:1:3', season: 1, episode: 3, episodeName: 'TBA' }
const entry = (id, more) => ({ id, type: 'series', name: id, videoId: `${id}:1:2`, season: 1, episode: 2, position: 95, duration: 100, finished: true, stream: null, updated: start - DAY, next: null, ...more })
fs.writeFileSync(path.join(scratch, 'progress.json'), JSON.stringify({
  tt1: entry('tt1', { next: TBA }), // saved before episodes that aren't out were left out
  tt2: entry('tt2'), // its next episode has no date
  tt3: entry('tt3', { position: 30, finished: false }), // part-watched, and its next one isn't out either
}))

const realFetch = globalThis.fetch
let name = 'TBA'
let asked = 0
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init)
  const id = /\/meta\/series\/(tt\d)\.json$/.exec(url)?.[1]
  if (!id) throw new TypeError('fetch failed')
  asked++
  const out = new Date(start - DAY).toISOString()
  const third = id === 'tt2' ? { name: 'No date' } : { name, released: new Date(start + 2 * DAY).toISOString() }
  const videos = [{ name: 'One', released: out }, { name: 'Two', released: out }, third].map((v, i) => ({ id: `${id}:1:${i + 1}`, season: 1, episode: i + 1, ...v }))
  return Response.json({ meta: { id, type: 'series', name: id, videos } })
}

const { startServer } = await import('../server/server.js')
const port = await startServer()
const list = async () => Object.fromEntries((await (await realFetch(`http://127.0.0.1:${port}/api/progress`)).json()).map((p) => [p.id, p]))
async function until(ok) {
  let l
  for (let i = 0; i < 100; i++) {
    l = await list()
    if (ok(l)) break
    await new Promise((r) => setTimeout(r, 20))
  }
  return l
}

test('hidden until its next episode is out, then back with its real name', async () => {
  let l = await until((x) => !x.tt1.next && x.tt2.next)
  assert.equal(l.tt1.next, null, 'a saved TBA goes')
  assert.equal(l.tt2.next?.episodeName, 'No date', 'no date counts as out')
  assert.equal(l.tt3.finished, false, 'part-watched stays')
  assert.equal(l.tt3.position, 30)

  const before = asked
  for (let i = 0; i < 5; i++) await list()
  assert.equal(asked, before, 'not looked up on every request')

  name = 'The real name'
  ahead = 2 * DAY + 1000
  l = await until((x) => x.tt1.next)
  assert.deepEqual(l.tt1.next, { ...TBA, episodeName: 'The real name' })
  assert.equal(l.tt1.updated, start - DAY, 'its place in the row and the sync stay the same')
})

// The server's timers would hold this file open. Not at once: Node can crash on Windows when it stops while a connection
// is still closing (UV_HANDLE_CLOSING).
after(() => { setTimeout(() => process.exit(0), 100) })
