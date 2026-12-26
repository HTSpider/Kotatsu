// The list itself (renderer/words.js), with a made-up server behind it and a plain object for the page's box.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

let answers = {}
const asked = []
const toasts = []
mock.module(new URL('../renderer/app.js', import.meta.url).href, { namedExports: {
  api: async (path, body) => { asked.push([path, body]); return answers[path](body) },
  esc: (v) => String(v ?? ''),
  toast: (text) => toasts.push(text),
} })
globalThis.window = new EventTarget()
const { episodeWords, isOpen, setOpen } = await import('../renderer/words.js')

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
const words = (n) => Array.from({ length: n }, (_, i) => ({ word: `語${i + 1}`, reading: `ご${i + 1}`, meaning: 'word' }))
const reply = (n, more = {}) => ({ count: { total: 100, known: 100 - n, words: words(n) }, add: true, mark: true, ...more })
const NOTHING = { count: null, add: false, mark: false }
const press = (box, w, word) => box.onclick({ target: { closest: () => ({ dataset: { w, word } }) } })
const rows = (box) => (box.innerHTML.match(/word-row/g) || []).length
const order = (box) => [...box.innerHTML.matchAll(/<b>(語\d+)<\/b>/g)].map((m) => m[1])
// How many columns the stylesheet would make: the made-up window's, or one in the player.
globalThis.getComputedStyle = (list) => ({ gridTemplateColumns: Array(list.columns).fill('302px').join(' ') })
const resize = (box, columns) => { box.columns = columns; window.dispatchEvent(new Event('resize')) }
async function open(first, fresh, columns = 1, folds = false) {
  answers = { '/api/settings': async () => ({}), '/api/words/1/1': async () => first, '/api/words/1/1/fresh': async () => fresh }
  asked.length = 0
  toasts.length = 0
  const classes = new Set()
  const box = { hidden: true, innerHTML: '', columns, classes, classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }, querySelector: () => (box.innerHTML.includes('words-list') ? { clientWidth: 1000, columns: box.columns } : null) }
  const there = []
  const list = episodeWords(box, { id: 1, episode: 1, title: 'Show', folds, onChange: (yes) => there.push(yes) })
  await settle()
  return { box, there, list }
}

test('switched off in Settings: nothing shows, and no new count is asked for, now or later', async () => {
  const { box, list, there } = await open({ ...NOTHING, off: true }, reply(3))
  list.refresh()
  await settle()
  assert.deepEqual([box.hidden, there, asked.map(([p]) => p)], [true, [], ['/api/words/1/1']])
})

test("the anime page's list starts folded, one press opens it without drawing it again, and it is remembered", async () => {
  const fold = (box) => { const line = { dataset: { w: 'fold' }, setAttribute: (k, v) => { line[k] = v } }; box.onclick({ target: { closest: () => line } }); return line['aria-expanded'] }
  const first = await open(NOTHING, reply(12), 1, true)
  assert.ok(first.box.classes.has('folded'))
  assert.match(first.box.innerHTML, /<button class="words-head" data-w="fold" aria-expanded="false"><b>You know 88 of 100 words/)
  const drawn = first.box.innerHTML
  assert.equal(fold(first.box), 'true')
  assert.equal(first.box.classes.has('folded'), false)
  assert.equal(first.box.innerHTML, drawn)
  assert.deepEqual(asked.at(-1), ['/api/settings', { wordsOpen: { page: true } }])
  const next = await open({ ...NOTHING, open: { page: false, player: true } }, reply(12), 1, true) // an answer from before the press
  assert.equal(next.box.classes.has('folded'), false)
  assert.equal(isOpen('player'), true) // from the settings file, as after a restart
  setOpen('player', false)
  assert.equal(isOpen('player'), false)
  assert.equal(fold(next.box), 'false')
  assert.ok((await open(NOTHING, reply(12), 1, true)).box.classes.has('folded'))
  assert.doesNotMatch((await open(NOTHING, reply(0), 1, true)).box.innerHTML, /data-w="fold"/) // nothing new: nothing to open
})

// A page with the switch on, in a window that's showing (or not).
let shown = null
async function telling(fresh, more = {}) {
  shown?.stop() // the one before is left, as a page is
  let visible = true
  globalThis.document = { get hidden() { return !visible }, querySelector: () => null }
  const opened = await open({ ...NOTHING, off: false }, fresh)
  shown = opened.list
  Object.assign(opened.box, { getClientRects: () => [1], closest: () => null })
  Object.assign(answers, { '/api/words/ready': async () => ({ open: false }), ...more })
  return { ...opened, line: () => /<b>(.*?)<\/b>/.exec(opened.box.innerHTML)?.[1], times: (p) => asked.filter(([x]) => x === p).length, show: (yes) => { visible = yes; window.dispatchEvent(new Event('visibilitychange')) } }
}

test('with the switch on there is always a count or a reason, from the first moment', async () => {
  let finish
  const slow = await telling(new Promise((resolve) => { finish = resolve }))
  assert.equal(slow.line(), 'Counting…')
  assert.deepEqual(slow.there, [true])
  finish(reply(3))
  await settle()
  assert.match(slow.box.innerHTML, /You know 97 of 100 words/)
  assert.deepEqual(slow.there, [true])
  for (const [unavailable, says] of [['empty', 'No Japanese subtitles for episode 1'], ['site', "Jimaku didn't answer"], ['old', 'Update Anki Card Miner to count your words'], ['error', "Anki Card Miner couldn't count the words"], ['something new', "Anki Card Miner couldn't count the words"]]) {
    const page = await telling({ ...NOTHING, unavailable })
    assert.equal(page.line(), says)
    assert.doesNotMatch(page.box.innerHTML, /<button/)
  }
  assert.equal((await telling({ count: { total: 0, known: 0, words: [] }, add: true, mark: true })).line(), 'No Japanese words in episode 1')
  assert.equal((await telling(Promise.reject(new Error('gone')))).line(), "Anki Card Miner couldn't count the words")
})

test('closed: the button only when it can be opened; it is looked for only while showing, and the count then comes by itself', async () => {
  assert.doesNotMatch((await telling({ ...NOTHING, unavailable: 'closed' })).box.innerHTML, /<button/)
  const page = await telling({ ...NOTHING, unavailable: 'closed', canOpen: true }, { '/api/words/open-miner': async () => ({ open: false }) })
  assert.equal(page.line(), 'Open Anki Card Miner to count your words')
  assert.match(page.box.innerHTML, /data-w="open">Open</)
  page.show(false)
  await settle()
  assert.equal(page.times('/api/words/ready'), 0)
  press(page.box, 'open')
  await settle()
  assert.equal(page.line(), 'Opening Anki Card Miner…')
  page.show(true)
  await settle()
  assert.equal(page.times('/api/words/ready'), 1)
  assert.equal(page.line(), 'Opening Anki Card Miner…')
  answers['/api/words/ready'] = async () => ({ open: true })
  answers['/api/words/1/1/fresh'] = async () => reply(3)
  page.show(true)
  await settle()
  assert.match(page.box.innerHTML, /You know 97 of 100 words/)
  page.show(true)
  await settle()
  assert.equal(page.times('/api/words/ready'), 2) // counted: no more looking
})

test('closed with a last count: the count shows, and + comes once it is open; left or switched off, nothing more is asked', async () => {
  const closed = { ...reply(3, { add: false, mark: false }), unavailable: 'closed' }
  const page = await telling(closed)
  assert.match(page.box.innerHTML, /You know 97/)
  answers['/api/words/ready'] = async () => ({ open: true })
  answers['/api/words/1/1/fresh'] = async () => reply(3)
  page.show(true)
  await settle()
  assert.match(page.box.innerHTML, /data-w="add"/)
  const left = await telling({ ...NOTHING, unavailable: 'closed' })
  left.list.stop()
  left.show(true)
  await settle()
  assert.equal(left.times('/api/words/ready'), 0)
  const off = await telling({ ...NOTHING, unavailable: 'closed' }, { '/api/words/ready': async () => ({ off: true }) })
  off.show(true)
  await settle()
  off.show(true)
  await settle()
  assert.deepEqual([off.box.hidden, off.times('/api/words/ready')], [true, 1])
})

test('Anki closed: said, asked again without the line changing, and Open refused is said', async () => {
  const page = await telling({ ...NOTHING, unavailable: 'anki' })
  assert.equal(page.line(), 'Open Anki to count your words')
  let finish
  answers['/api/words/1/1/fresh'] = () => new Promise((resolve) => { finish = resolve })
  page.show(true)
  await settle()
  assert.equal(page.line(), 'Open Anki to count your words')
  finish(reply(3))
  await settle()
  assert.match(page.box.innerHTML, /You know 97/)
  const refused = await telling({ ...NOTHING, unavailable: 'closed', canOpen: true }, { '/api/words/open-miner': async () => ({ error: "Anki Card Miner couldn't be opened." }) })
  press(refused.box, 'open')
  await settle()
  assert.deepEqual(toasts, ["Anki Card Miner couldn't be opened."])
  assert.match(refused.box.innerHTML, /data-w="open"/)
  refused.list.stop()
})

test('the count, five words, and five more', async () => {
  const { box, there } = await open(NOTHING, reply(12))
  assert.equal(box.hidden, false)
  assert.deepEqual(there, [true])
  assert.match(box.innerHTML, /You know 88 of 100 words/)
  assert.doesNotMatch(box.innerHTML, /\d%<|\d% /) // no percentage in the words
  assert.equal(rows(box), 5)
  press(box, 'more')
  assert.equal(rows(box), 10)
  press(box, 'more')
  assert.equal(rows(box), 12)
  assert.doesNotMatch(box.innerHTML, /data-w="more"/)
})

test('three columns: fifteen words, More adds five whole rows, and a tick or Undo moves nothing and leaves no hole', async () => {
  const { box } = await open(NOTHING, reply(40), 3)
  const first = (n) => words(n).map((w) => w.word)
  assert.deepEqual(order(box), first(15))
  assert.equal(box.innerHTML.match(/word-first/g).length, 3)
  press(box, 'more')
  assert.deepEqual(order(box), first(30))
  answers['/api/words/known'] = async (b) => ({ known: b.known, changed: true, count: { total: 100, known: 60 } })
  for (const [what, word, there] of [['known', '語2', 33], ['known', '語31', 33], ['known', '語32', 33], ['known', '語33', 36], ['undo', '語2', 36], ['undo', '語33', 36], ['undo', '語31', 36], ['undo', '語32', 36]]) {
    press(box, what, word)
    await settle()
    assert.deepEqual(order(box), first(there), `${what} ${word}`)
  }
  press(box, 'more')
  assert.deepEqual(order(box), first(40))
  assert.doesNotMatch(box.innerHTML, /data-w="more"/)
})

test('another window width: whole rows again, and no word swaps places or goes', async () => {
  const { box, list } = await open(NOTHING, reply(40), 3)
  for (const [columns, there] of [[2, 16], [1, 16], [3, 18], [2, 18]]) {
    resize(box, columns)
    assert.deepEqual(order(box), words(there).map((w) => w.word), `${columns} columns`)
  }
  list.stop()
  resize(box, 3)
  assert.equal(rows(box), 18)
  const narrow = await open(NOTHING, reply(40), 2)
  assert.equal(rows(narrow.box), 10)
})

test('the last count shows while the new one is still being made', async () => {
  let finish
  const { box } = await open(reply(3), new Promise((resolve) => { finish = resolve }))
  assert.match(box.innerHTML, /You know 97 of 100 words/)
  finish(reply(2))
  await settle()
  assert.match(box.innerHTML, /You know 98 of 100 words/)
})

test('a new count never moves the rows on screen, whatever its order', async () => {
  let finish
  const { box } = await open(reply(8), new Promise((resolve) => { finish = resolve }))
  const order = () => [...box.innerHTML.matchAll(/<b>(語\d+)<\/b>/g)].map((m) => m[1])
  answers['/api/words/known'] = async () => ({ known: true, changed: true, count: { total: 100, known: 93 } })
  press(box, 'known', '語3')
  await settle()
  assert.deepEqual(order(), ['語1', '語2', '語3', '語4', '語5', '語6'])
  // The new count: another order, 語2 known meanwhile, and a word that wasn't there.
  finish(reply(0, { count: { total: 101, known: 95, words: ['語9', '語8', '語7', '語6', '語5', '語4', '語1'].map((word) => ({ word, reading: word, meaning: '' })) } }))
  await settle()
  assert.deepEqual(order(), ['語1', '語2', '語3', '語4', '語5', '語6', '語9'])
  assert.doesNotMatch(box.innerHTML, /data-word="語2"/) // known by now: nothing to press
  assert.match(box.innerHTML, /data-w="undo" data-word="語3"/)
})

test('nothing shows with no subtitles, or an older Anki Card Miner', async () => {
  const none = await open(NOTHING, NOTHING)
  assert.equal(none.box.hidden, true)
  assert.deepEqual(none.there, [])
  const old = await open(reply(3), NOTHING)
  assert.equal(old.box.hidden, true)
  assert.deepEqual(old.there, [true, false])
})

test('closed: the last count without + or the tick; Anki not ready: no +', async () => {
  const closed = await open(reply(3, { add: false, mark: false }), reply(3, { add: false, mark: false }))
  assert.match(closed.box.innerHTML, /You know 97/)
  assert.doesNotMatch(closed.box.innerHTML, /data-w="(add|known)"/)
  const notReady = await open(NOTHING, reply(3, { add: false }))
  assert.doesNotMatch(notReady.box.innerHTML, /data-w="add"/)
  assert.match(notReady.box.innerHTML, /data-w="known"/)
})

test('the tick, its Undo, and none when the word was known before', async () => {
  const { box } = await open(NOTHING, reply(8))
  answers['/api/words/known'] = async (b) => ({ known: b.known, changed: b.word !== '語2', count: { total: 100, known: b.known ? 93 : 92 } })
  press(box, 'known', '語1')
  await settle()
  assert.match(box.innerHTML, /You know 93/)
  assert.match(box.innerHTML, /data-w="undo" data-word="語1"/)
  assert.equal(rows(box), 6) // the word keeps its place, with five still to do
  press(box, 'undo', '語1')
  await settle()
  assert.deepEqual(asked.at(-1)[1], { id: 1, episode: 1, word: '語1', known: false })
  assert.match(box.innerHTML, /data-w="known" data-word="語1"/)
  press(box, 'known', '語2')
  await settle()
  assert.doesNotMatch(box.innerHTML, /data-w="undo"/)
})

test('+ says Added, pressing twice asks once, and Undo comes once the card is made', async () => {
  const { box } = await open(NOTHING, reply(3))
  answers['/api/words/add'] = async () => ({ ok: true, count: { total: 100, known: 98 } })
  press(box, 'add', '語1')
  press(box, 'add', '語1')
  assert.doesNotMatch(box.innerHTML, /data-w="undo"/)
  await settle()
  assert.equal(asked.filter(([p]) => p === '/api/words/add').length, 1)
  assert.match(box.innerHTML, /Added/)
  assert.match(box.innerHTML, /data-w="undo" data-word="語1"/)
})

test("+'s Undo puts the word back in its place, on the page and in the player, and no row moves or goes", async () => {
  const page = await open(NOTHING, reply(8))
  const player = await open(NOTHING, reply(8))
  const order = (box) => [...box.innerHTML.matchAll(/<b>(語\d+)<\/b>/g)].map((m) => m[1])
  answers['/api/words/add'] = async () => ({ ok: true, count: { total: 100, known: 93 } })
  answers['/api/words/add-undo'] = async () => ({ ok: true, count: { total: 100, known: 92 } })
  press(player.box, 'add', '語2')
  await settle()
  const before = order(player.box)
  assert.equal(before.length, 6)
  press(player.box, 'undo', '語2')
  press(player.box, 'undo', '語2')
  await settle()
  assert.deepEqual(asked.filter(([p]) => p === '/api/words/add-undo'), [['/api/words/add-undo', { id: 1, episode: 1, word: '語2' }]])
  for (const { box } of [page, player]) {
    assert.match(box.innerHTML, /You know 92/)
    assert.deepEqual(order(box), before)
    assert.match(box.innerHTML, /data-w="add" data-word="語2"/)
    assert.match(box.innerHTML, /data-w="known" data-word="語2"/)
    assert.doesNotMatch(box.innerHTML, /Added/)
  }
})

test("+'s Undo refused: the problem is said and the row stays Added; closed takes the buttons away", async () => {
  const { box } = await open(NOTHING, reply(3))
  answers['/api/words/add'] = async () => ({ ok: true, count: { total: 100, known: 98 } })
  press(box, 'add', '語1')
  await settle()
  answers['/api/words/add-undo'] = async () => ({ error: "This Anki Card Miner can't do that yet.", old: true })
  press(box, 'undo', '語1')
  await settle()
  assert.deepEqual(toasts, ["This Anki Card Miner can't do that yet."])
  assert.match(box.innerHTML, /Added/)
  assert.match(box.innerHTML, /You know 98/)
  answers['/api/words/add-undo'] = async () => ({ error: "Anki Card Miner isn't open.", closed: true })
  press(box, 'undo', '語1')
  await settle()
  assert.equal(toasts.length, 2)
  assert.match(box.innerHTML, /Added/)
  assert.doesNotMatch(box.innerHTML, /data-w="(undo|add|known)"/)
})

test('a problem is said, and the word stays; closed since then takes the buttons away', async () => {
  const { box } = await open(NOTHING, reply(3))
  answers['/api/words/add'] = async () => ({ error: "Anki Card Miner isn't open.", closed: true })
  press(box, 'add', '語1')
  await settle()
  assert.deepEqual(toasts, ["Anki Card Miner isn't open."])
  assert.equal(rows(box), 3)
  assert.doesNotMatch(box.innerHTML, /data-w="(add|known)"/)
})

test('the page and the player agree: a word dealt with in one is dealt with in the other', async () => {
  const page = await open(NOTHING, reply(3))
  const player = await open(NOTHING, reply(3))
  answers['/api/words/known'] = async () => ({ known: true, changed: true, count: { total: 100, known: 98 } })
  press(player.box, 'known', '語1')
  await settle()
  for (const { box } of [page, player]) {
    assert.match(box.innerHTML, /You know 98/)
    assert.match(box.innerHTML, /data-w="undo" data-word="語1"/)
  }
  page.list.stop()
  press(player.box, 'undo', '語1')
  await settle()
  assert.match(page.box.innerHTML, /data-w="undo" data-word="語1"/) // closed: left as it was
})

test('after the page or video is closed nothing is drawn', async () => {
  let finish
  const { box, list } = await open(NOTHING, new Promise((resolve) => { finish = resolve }))
  list.stop()
  finish(reply(3))
  await settle()
  assert.equal(box.hidden, true)
})
