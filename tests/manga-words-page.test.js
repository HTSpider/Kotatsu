// Count words, its progress, Stop and the lines that say why not (renderer/mangawords.js), against a made-up Kotatsu. Its
// requests to the real server are in manga-pages.test.js.
import { test as nodeTest, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

let answers = {}
const asked = []
let held = 0 // requests still waiting for an answer
let most = 0
mock.module(new URL('../renderer/app.js', import.meta.url).href, { namedExports: {
  api: async (path, body, { until } = {}) => {
    asked.push(path)
    most = Math.max(most, ++held)
    const gone = new Promise((_, reject) => until?.addEventListener('abort', () => reject(new Error('aborted'))))
    gone.catch(() => {})
    try { return await Promise.race([answers[path](body), gone]) } finally { held-- }
  },
  esc: (value) => String(value ?? ''),
  toast: () => {},
} })
globalThis.window = new EventTarget()
globalThis.location = { hash: '' }
globalThis.document = { hidden: false, querySelector: () => null }
const { chapterWords } = await import('../renderer/mangawords.js')
const test = (name, fn) => nodeTest(name, { timeout: 8000 }, fn)
const later = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))

// Just enough of an element: what's asked for by a selector is looked up in its HTML, and text or a width set on it is kept.
function element() {
  let html = ''
  const found = new Map()
  const classes = new Set()
  return {
    hidden: false, classes, dataset: {}, said: (s) => found.get(s)?.textContent, wide: () => found.get('.words-bar i')?.style.width,
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), remove: (name) => classes.delete(name) },
    get innerHTML() { return html },
    set innerHTML(value) { html = value; found.clear() },
    querySelector(selector) {
      const what = selector === '.words-head b' ? 'b' : selector
      const has = { b: '<b>', '.words-bar': 'words-bar', '.words-bar i': 'words-bar', '.words-list': 'words-list' }[what]
      if (!has || !html.includes(has)) return null
      if (!found.has(what)) found.set(what, what === '.words-list' ? list() : { textContent: '', style: {} })
      return found.get(what)
    },
    getClientRects: () => [1], closest: () => null,
  }
}
// The word list, its rows only counted: words-list.test.js covers what's in them.
const list = () => ({ children: Array.from({ length: 60 }, () => ({ contains: () => false, remove() {} })), addEventListener() {}, insertAdjacentHTML() {} })
const press = (box, w) => box.onclick({ target: { closest: () => ({ dataset: { w } }) } })
const NONE = { count: null, add: false, mark: false, off: false, open: {} }
const COUNT = { count: { total: 93, known: 33, about: true, words: [{ word: '内緒', reading: 'ないしょ', meaning: 'secret' }] }, add: true, mark: true }
let answer = null // answers the ask that's waiting
let id = 0
beforeEach(() => {
  id++
  asked.length = 0
  held = most = 0
  location.hash = `#/manga/${id}?lang=ja`
  answers = {
    [`/api/words/${id}/83.5`]: () => NONE, [`/api/words/${id}/83.5/fresh`]: () => COUNT, '/api/settings': () => ({}),
    [`/api/manga/${id}/words`]: () => new Promise((resolve) => { answer = resolve }), [`/api/manga/${id}/words/stop`]: () => ({ ok: true }),
  }
})
const at = (more = {}) => ({ page: 6, of: 18, waiting: false, loading: false, seen: 'x', ...more })
const page = () => { const box = element(); const button = element(); return { box, button, view: chapterWords(box, { id, chapter: 83.5, title: 'Made up', label: 'Chapter 83.5', folds: true, button }) } }
const times = (what) => asked.filter((p) => p === `/api/manga/${id}/words${what}`).length

test('the page: a button, then how far it has got, then the count; nothing is read before the press', async () => {
  const { box, button, view } = page()
  await later()
  assert.deepEqual([button.hidden, box.hidden, asked], [false, true, [`/api/words/${id}/83.5`]])
  button.onclick()
  assert.deepEqual([button.hidden, box.hidden, box.said('b')], [true, false, 'Counting words'])
  answer(at())
  await later()
  assert.deepEqual([box.said('b'), Math.round(parseFloat(box.wide())), times(''), held], ['Counting words, page 7 of 18', 39, 2, 1])
  assert.match(box.innerHTML, /Chapter 83\.5/)
  answer(at({ waiting: true }))
  await later()
  assert.equal(box.said('b'), 'Waiting, something is full screen, page 7 of 18')
  answer(at({ loading: true }))
  await later()
  assert.equal(box.said('b'), 'Anki Card Miner is getting ready, page 7 of 18')
  answers[`/api/words/${id}/83.5`] = () => COUNT
  answer({ reply: COUNT })
  await later()
  assert.equal(box.said('b'), 'You know about 33 of 93 words')
  assert.match(box.innerHTML, /words-list/)
  assert.equal(button.hidden, true)
  view.stop()
})

test('switched off: nothing shows and nothing more is asked; switched off meanwhile, it all goes', async () => {
  answers[`/api/words/${id}/83.5`] = () => ({ ...NONE, off: true })
  const off = page()
  await later()
  assert.deepEqual([off.box.hidden, off.button.hidden, asked.length], [true, true, 1])
  off.view.stop()
  answers[`/api/words/${id}/83.5`] = () => NONE
  const { box, button, view } = page()
  await later()
  button.onclick()
  answer({ reply: { ...NONE, off: true } })
  await later()
  assert.deepEqual([box.hidden, button.hidden], [true, true])
  view.stop()
})

test('counted before: the count at once, with no button; pages left out are said beside it', async () => {
  const counted = { ...COUNT, count: { ...COUNT.count, missed: 1 } }
  answers[`/api/words/${id}/83.5`] = () => counted
  const { box, button, view } = page()
  const panel = element()
  const reader = chapterWords(panel, { id, chapter: 83.5, title: 'Made up' })
  await later()
  assert.equal(box.said('b'), 'You know about 33 of 93 words')
  assert.match(box.innerHTML, /Chapter 83\.5, Read from its pages, 1 page couldn't be read/)
  assert.equal(panel.dataset.missed, "1 page couldn't be read")
  assert.deepEqual([button.hidden, times('')], [true, 0])
  view.stop()
  reader.stop()
})

test("every reason has its line, and it can be asked for again unless there's nothing to count", async () => {
  const lines = { closed: 'Open Anki Card Miner to count', anki: 'Open Anki to count', old: 'Update Anki Card Miner', none: 'No Japanese words in chapter 83.5', pages: "Couldn't open the pages of chapter 83.5", screen: 'full screen',
    loading: 'still getting ready', reader: 'Read one bubble in Anki Card Miner first', windows: "Windows' Japanese text reader", missed: 'Too many pages of chapter 83.5', error: "couldn't count" }
  const { box, button, view } = page()
  await later()
  for (const [why, line] of Object.entries(lines)) {
    button.onclick()
    answer({ reply: { count: null, add: false, mark: false, unavailable: why } })
    await later()
    assert.ok(box.innerHTML.includes(line), `${why}: ${box.innerHTML}`)
    assert.deepEqual([box.hidden, button.hidden], [false, why === 'none'])
  }
  view.stop()
})

const look = () => window.dispatchEvent(new Event('visibilitychange')) // as the timer does, without waiting for it
const cant = (unavailable, more = {}) => ({ reply: { count: null, add: false, mark: false, unavailable, ...more } })

test('closed: Open starts Anki Card Miner, and the count that was asked for goes on by itself; never without a press', async () => {
  Object.assign(answers, { '/api/words/ready': () => ({ open: false }), '/api/words/open-miner': () => ({ open: false }) })
  const { box, button, view } = page()
  await later()
  look()
  await later()
  assert.equal(asked.length, 1) // not asked for: nothing is looked for
  button.onclick()
  answer(cant('closed', { canOpen: true }))
  await later()
  assert.match(box.innerHTML, /to count your words<\/b><button[^>]*data-w="open">Open</)
  press(box, 'open')
  look()
  await later()
  assert.match(box.innerHTML, /Opening Anki Card Miner…/)
  assert.equal(times(''), 1)
  answers['/api/words/ready'] = () => ({ open: true })
  look()
  await later()
  assert.deepEqual([box.said('b'), times('')], ['Counting words', 2])
  location.hash = '#/home'
  view.stop()
  await later(20)
  look()
  assert.equal(held, 0)
})

test('Anki closed: looked for again with the line left as it is, then the count', async () => {
  const { box, button, view } = page()
  await later()
  button.onclick()
  answer(cant('anki'))
  await later()
  const line = box.innerHTML
  look()
  await later()
  answer(at({ page: 0, of: 0 }))
  await later()
  assert.deepEqual([times(''), box.innerHTML === line, button.hidden], [3, true, false])
  answers[`/api/words/${id}/83.5`] = () => COUNT
  answer({ reply: COUNT })
  await later()
  assert.equal(box.said('b'), 'You know about 33 of 93 words')
  view.stop()
})

test('switched off while it waits for Anki Card Miner: it all goes, and nothing more is asked', async () => {
  answers['/api/words/ready'] = () => ({ off: true })
  const { box, button, view } = page()
  await later()
  button.onclick()
  answer(cant('closed'))
  await later()
  look()
  await later()
  const before = asked.length
  look()
  await later()
  assert.deepEqual([box.hidden, button.hidden, asked.length], [true, true, before])
  view.stop()
})

test("a counted chapter's list calls it a chapter, not an episode", async () => {
  answers[`/api/words/${id}/83.5`] = () => ({ ...COUNT, off: false })
  answers[`/api/words/${id}/83.5/fresh`] = () => ({ count: { total: 0, known: 0, words: [] }, add: true, mark: true })
  const { box, view } = page()
  await later()
  assert.match(box.innerHTML, /No Japanese words in chapter 83\.5/)
  view.stop()
})

test('an ask that fails is asked again; three in a row and it says so', async () => {
  const { box, button, view } = page()
  await later()
  let fails = 2
  const ask = answers[`/api/manga/${id}/words`]
  answers[`/api/manga/${id}/words`] = () => { if (fails-- > 0) throw new Error('gone'); return ask() }
  button.onclick()
  await later(750)
  answer(at())
  await later()
  assert.equal(box.said('b'), 'Counting words, page 7 of 18')
  fails = 9
  answer(at())
  await later(800)
  assert.match(box.innerHTML, /couldn't count the words/)
  view.stop()
})

test('Stop lets go of the request at once and tells the server, and the button comes back', async () => {
  const { box, button, view } = page()
  await later()
  button.onclick()
  assert.equal(held, 1)
  press(box, 'stop')
  await later()
  assert.deepEqual([held, box.hidden, button.hidden, times('/stop')], [0, true, false, 1])
  await later(400)
  assert.equal(times(''), 1)
  view.stop()
})

test('the page and the reader share one request, and leaving both for another page drops it at once', async () => {
  const first = page()
  await later()
  first.button.onclick()
  const box = element()
  let on = 0
  const reader = chapterWords(box, { id, chapter: 83.5, title: 'Made up', onChange: () => { on++ } })
  await later()
  answer(at({ page: 1, of: 3 }))
  await later()
  assert.deepEqual([on, box.said('b'), held], [1, 'Counting words, page 2 of 3', 1])
  assert.ok(most <= 2, `${most} at once`)
  reader.stop()
  await later(300)
  assert.deepEqual([held, times('/stop')], [1, 0]) // the page still shows it
  location.hash = '#/home'
  first.view.stop()
  await later(20)
  assert.deepEqual([held, times('/stop')], [0, 1])
})

test('the reader closed, and the page slow to come back: the count goes on, and shows there', async () => {
  const first = page()
  await later()
  first.button.onclick()
  answer(at({ page: 1, of: 3 }))
  await later()
  first.view.stop()
  await later(2500) // longer than the 1.5 seconds it used to be given
  const back = page()
  await later()
  assert.deepEqual([held, times('/stop'), back.box.said('b')], [1, 0, 'Counting words, page 2 of 3'])
  location.hash = '#/home'
  back.view.stop()
  await later(20)
  assert.equal(held, 0)
})

test("the reader's panel has the button in it, and says why under the same words", async () => {
  const box = element()
  const reader = chapterWords(box, { id, chapter: 83.5, title: 'Made up' })
  await later()
  assert.match(box.innerHTML, /data-w="count".*Count words/)
  press(box, 'count')
  answer({ reply: { unavailable: 'closed' } })
  await later()
  assert.match(box.innerHTML, /Open Anki Card Miner to count your words[^]*Count words/)
  reader.stop()
})
