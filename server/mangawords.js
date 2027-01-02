// The words of a Japanese manga chapter. Anki Card Miner reads the speech on each page, one page at a time and only when
// asked for; from there it is counted, listed, ticked and added like an episode's (words.js). What it read is kept
// beside the count, so counting again only takes the count, and a word's bubble can be cut for its card.
import * as words from './words.js'
import * as miner from './miner.js'
import * as player from './player.js'
import { chapterPages, howMany, pagePicture, volumeChapters, volumeOf } from './chapterpages.js'
import * as wordcheck from './wordcheck.js'
import * as wordlists from './wordlists.js'
import { textOf, keepText, bubblesOf, forCard, missedIn, isVolume, partOf } from './mangatext.js'
import { note } from './log.js'

const { on } = words // Settings › Japanese learning, the same check as an episode's
const NOTHING = { count: null, add: false, mark: false }

const reading = new Map() // chapter -> { page, of, loading } while it's being read
const nameOf = (id, chapter) => `${Number(id)}-${partOf(chapter)}`
// How far reading a chapter has got: { page, of, loading }, or null when it isn't being read.
export const progress = (id, chapter) => reading.get(nameOf(id, chapter)) || null

// Why reading stopped: 'left', 'off', or why it can't be done now: 'closed', 'old', 'loading' (still getting
// ready), 'reader' and 'windows' (what it reads with isn't on this PC), 'missed' (too many pages), 'pages' or 'error'.
const stop = (why) => Object.assign(new Error(why), { why })
const orStop = (why) => () => { throw stop(why) }

// One page at a time, whichever chapters are asked for.
let turn = Promise.resolve()
function inTurn(job) {
  const mine = turn.then(job)
  turn = mine.catch(() => {})
  return mine
}

// "…", "！？" and drawn-out sounds hide words from the count. The long mark of a word such as コーヒー stays.
// So does one inside any word (らーめん, すごーい): Anki Card Miner tries those with and without it.
export const plain = (text) => text.replace(/[…‥．！？!?〜～]+/g, ' ')
  .replace(/ー+(?=[ぁ-ゖァ-ヺ一-鿿々])/g, 'ー')
  .replace(/ー{2,}|(?<![ァ-ヺー])ー(?![ぁ-ゖァ-ヺ一-鿿々])/g, ' ').trim()

const isBox = (box) => Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === 'number' && n >= 0 && n <= 1) && box[0] < box[2] && box[1] < box[3]
const clean = (bubbles) => bubbles.filter((b) => typeof b?.text === 'string' && b.text.trim() && isBox(b.box))
  .map((b) => ({ box: b.box, text: b.text.replace(/\s*\n\s*/g, '').trim() }))

// A page that can't be read is left out, and the count says so. More than one in ten, and it wouldn't be a fair count.
const tooMany = (text) => missedIn(text) > Math.max(1, Math.floor(text.of / 10))
// What Anki Card Miner says is wrong (its `code`): with that page only, or with reading any page.
const THIS_PAGE = new Set(['big', 'picture', 'slow'])
const ANY_PAGE = new Set(['reader', 'windows'])

// A chapter that has been read to its end, as lines for the count, or null. `start` is the bubble's number, and comes
// back with each word.
export function lines(id, chapter) {
  const text = textOf(id, chapter)
  if (text?.list) return text.list.map((w, n) => ({ text: w.text, entry: w.entry, start: n, end: n, times: w.times, rank: w.rank }))
  if (!text || text.pages.length < text.of || tooMany(text)) return null
  return bubblesOf(text).map((b, n) => ({ text: plain(b.text), start: n, end: n })).filter((l) => l.text)
}

const ranked = (list) => Boolean(list?.[0]?.entry) && 'rank' in list[0]
// The same, for a count nobody pressed: a kept list without dictionary numbers and ranks is asked for again first.
export async function newest(id, part) {
  if (textOf(id, part)?.list && !ranked(textOf(id, part).list)) {
    const list = await wordlists.wordsOf(id, partOf(part)).catch(() => null)
    if (list) keepText(id, part, { list })
  }
  return lines(id, part) || []
}

// The list of the volume a chapter is in says how common its words are (words.js), so it's there before the chapter is counted.
async function volumeList(id, chapter, listOf) {
  const volume = `v${volumeOf(id, chapter)}`
  if (!isVolume(volume)) return
  const before = textOf(id, volume)
  if (before && (!before.list || ranked(before.list))) return
  const list = await listOf(id, volume).catch(() => null)
  if (list) keepText(id, volume, { list })
}
// The last count of a word list put in order, most common first, when it was counted before lists said so. Needs no Anki Card Miner.
export async function sortKept(id, part) {
  const list = textOf(id, part)?.list
  if (!list || ranked(list)) return
  await newest(id, part)
  if (ranked(textOf(id, part)?.list)) words.sortKept(id, part)
}

// Reads the pages that haven't been read yet, and tries ones left out before again. Each one is kept as it's done, so coming
// back carries on from there. change(state) is told how far it has got.
async function read(id, chapter, wanted, { findPages, picture, pause, limit, getReady, change }) {
  const go = () => { if (!on()) throw stop('off'); if (!wanted()) throw stop('left') }
  go()
  if (!await miner.isOpen()) throw stop('closed')
  const pages = await findPages(id, chapter, true).catch(orStop('pages'))
  if (!pages || !howMany(pages)) throw stop('pages')
  const of = howMany(pages)
  const before = textOf(id, chapter)
  const text = before?.of === of ? before : { of, pages: [] }
  const todo = Array.from({ length: of }, (_, n) => n).filter((n) => !text.pages[n])
  const state = { page: of - todo.length, of, loading: false }
  const began = Date.now()
  const from = todo.length
  let loading = 0 // when it first said it's still getting ready
  go()
  reading.set(nameOf(id, chapter), state)
  change(state)
  const set = (what) => { if (Object.entries(what).some(([k, v]) => state[k] !== v)) change(Object.assign(state, what)) }
  try {
    while (todo.length) {
      await inTurn(async () => {
        go()
        const page = await picture(pages, todo[0]).catch(orStop('pages'))
        go() // a site can take a while
        // Dropped straight away when nobody wants it any more: Anki Card Miner then stops at the next bubbles, and that page
        // isn't kept.
        const drop = new AbortController()
        const look = setInterval(() => { if (!on() || !wanted()) drop.abort() }, Math.min(pause, 250))
        const reply = await miner.words('/manga-read', { picture: page.toString('base64') }, limit, drop.signal).finally(() => clearInterval(look))
        if (reply?.dropped) return
        if (reply?.old) throw stop('old')
        // Open, but it hung up or its answer can't be read: not closed, or the page would count again and again by itself.
        if (reply?.closed) throw stop(await miner.isOpen() ? 'error' : 'closed')
        if (reply?.code === 'loading') {
          loading ||= Date.now()
          if (Date.now() - loading > getReady) throw stop('loading')
          set({ loading: true })
          await new Promise((resolve) => setTimeout(resolve, pause))
          return
        }
        if (ANY_PAGE.has(reply?.code)) throw stop(reply.code)
        const missed = THIS_PAGE.has(reply?.code)
        if (!missed && !Array.isArray(reply?.bubbles)) throw stop('error')
        loading = 0
        text.pages[todo.shift()] = missed ? null : clean(reply.bubbles)
        keepText(id, chapter, text)
        if (tooMany(text) && !todo.some((n) => n < text.pages.length)) throw stop('missed')
        set({ page: of - todo.length, loading: false })
      })
    }
    note(`words: ${from} manga pages read in ${((Date.now() - began) / 1000).toFixed(1)}s`)
  } finally {
    reading.delete(nameOf(id, chapter))
  }
}

// A volume is its chapters, read one after another. One with too many pages that can't be read doesn't stop the rest: the
// volume is judged as a whole (lines).
async function readVolume(id, volume, wanted, { chaptersIn, change, ...options }) {
  const chapters = chaptersIn(id, volume.slice(1))
  if (!chapters.length) throw stop('pages')
  keepText(id, volume, { chapters })
  for (const [n, chapter] of chapters.entries()) {
    if (lines(id, chapter)) continue
    await read(id, chapter, wanted, { ...options, change: (state) => change({ ...state, part: n + 1, parts: chapters.length }) })
      .catch((error) => { if (error.why !== 'missed') throw error })
  }
}

// A chapter's (or a volume's) words, reading its pages first if need be: { count, add, mark }, as for an episode. `unavailable` says why
// it couldn't be read or counted just now, beside the last count if there is one. Nothing is tried again by itself.
// signal: aborted once whoever asked has left; the page being read is dropped, and the ones before it are kept.
export async function count(id, chapter, { signal = null, findPages = chapterPages, picture = pagePicture, pause = 2000, limit = 120000, getReady = 240000, chaptersIn = volumeChapters, listOf = wordlists.wordsOf, change = () => {} } = {}) {
  if (!on()) return NOTHING
  const linesFor = async (wanted) => {
    await null // words.js notes who is asking just after it calls this; before that, everyone seems to have left
    const options = { findPages, picture, pause, limit, getReady, change }
    // A checked word list first, if there is one. Its pages are only read when there isn't.
    // One kept from before its words had their dictionary numbers and ranks is asked for again.
    const before = textOf(id, chapter)?.list
    if (!ranked(before)) {
      const list = await listOf(id, partOf(chapter)).catch(() => {
        if (before) return null
        if (isVolume(chapter) && !chaptersIn(id, chapter.slice(1)).length) throw stop('lists') // no pages to read instead
        return null
      })
      if (!on()) throw stop('off')
      if (list) keepText(id, chapter, { list })
    }
    if (!lines(id, chapter)) await (isVolume(chapter) ? readVolume(id, chapter, wanted, { ...options, chaptersIn }) : read(id, chapter, wanted, options))
    if (!isVolume(chapter) && !textOf(id, chapter)?.list) await volumeList(id, chapter, listOf)
    if (!on()) throw stop('off')
    return lines(id, chapter) || []
  }
  for (let again = false; ; again = true) {
    try {
      const reply = await words.fresh(id, chapter, { linesFor, signal })
      if (!reply || reply.add) return reply
      if (!on()) return NOTHING
      // Read, but not counted: no speech in it, or why words.js couldn't.
      const none = !lines(id, chapter)?.length
      return { ...reply, unavailable: none ? (missedIn(textOf(id, chapter) || { pages: [] }) ? 'missed' : 'none') : reply.unavailable || 'old' }
    } catch (error) {
      if (!error.why) throw error
      if (error.why === 'off') return NOTHING
      if (error.why === 'left') {
        if (signal?.aborted) return null
        if (again) return NOTHING
        continue // it was stopping for someone who left, just as this page asked: once more, never round and round
      }
      note(`words: a manga ${isVolume(chapter) ? 'volume' : 'chapter'} couldn't be read (${error.why})`)
      return { count: words.last(id, chapter), add: false, mark: false, unavailable: error.why }
    }
  }
}

// A goal's chapters are read behind what's shown, one after another, when its words came from a list: then each card has the
// panel its word is said in, and any of those chapters can be the goal at once. Stops when Anki Card Miner is closed and
// goes on the next time it's open. wanted(): still the goal.
let ahead = null
const looked = new Set() // volumes whose cards were looked at since Kotatsu was opened
const passed = new Set() // ones that couldn't be read, not tried again until Kotatsu is opened again
export const canRead = (id, chapter) => !passed.has(nameOf(id, chapter))
export function readAhead(id, part, wanted, options = {}) {
  const { chaptersIn = volumeChapters } = options
  const volume = isVolume(part) ? part.slice(1) : volumeOf(id, part)
  if (ahead || volume == null || (isVolume(part) && !textOf(id, part)?.list)) return ahead
  const left = new AbortController()
  const look = setInterval(() => { if (!on() || !wanted()) left.abort() }, 1000)
  ahead = (async () => {
    const chapters = chaptersIn(id, volume)
    if (!looked.has(`${id} ${volume}`)) { looked.add(`${id} ${volume}`); await fillPictures(id, chapters, options) }
    for (const chapter of chapters) {
      if (left.signal.aborted) return
      if (words.last(id, chapter) || passed.has(nameOf(id, chapter))) continue
      const reply = await count(id, chapter, { ...options, signal: left.signal })
      if (['closed', 'anki', 'loading'].includes(reply?.unavailable)) return
      if (!reply?.count) passed.add(nameOf(id, chapter))
      else await fillPictures(id, chapters, options)
    }
  })().catch((error) => note(`words: reading ahead stopped: ${error.message}`)).finally(() => { clearInterval(look); ahead = null })
  return ahead
}

// ----- Asked for by the page -----

// A count can take minutes, and the window gives up on a request long before that. So each of the
// page's asks starts the count or joins it, and is answered as soon as something changes, or after 20 seconds with nothing
// new. Once no ask has come for 5 seconds the page has gone, and the count stops.
const runs = new Map() // chapter -> { left, now, reply, asks, waiting, timer }
const placeOf = (now) => `${now.part || ''}:${now.page}/${now.of}/${now.loading}`
const wake = (run) => { for (const go of run.waiting) go(); run.waiting.clear() }

// { reply } once it's counted, or how far it has got: { page, of, loading, seen }. seen: the `seen` of the last
// answer, so only something new is answered at once. gone: aborted when the page has let go of this ask.
export async function ask(id, chapter, { seen = '', gone = null, hold = 20000, silence = 5000, ...options } = {}) {
  if (!on()) return { reply: { ...NOTHING, off: true } }
  const key = nameOf(id, chapter)
  if (!runs.has(key)) {
    const run = { left: new AbortController(), now: { page: 0, of: 0, loading: false, ...progress(id, chapter) }, reply: null, asks: 0, waiting: new Set(), timer: null }
    runs.set(key, run)
    // Stopped and pressed again at once, the reading under way carries on for the new run: so whichever is there now is told.
    const change = (state) => { const now = runs.get(key) || run; now.now = { ...state }; wake(now) }
    count(id, chapter, { ...options, signal: run.left.signal, change })
      .catch((error) => { note(`words: counting a manga chapter failed: ${error.message}`); return { ...NOTHING, unavailable: 'error' } })
      .then((reply) => { run.reply = on() ? reply || NOTHING : { ...NOTHING, off: true }; wake(run) })
  }
  const run = runs.get(key)
  run.asks++
  clearTimeout(run.timer)
  if (!run.reply && placeOf(run.now) === seen && !gone?.aborted) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, hold)
      const go = () => { clearTimeout(timer); resolve() }
      run.waiting.add(go)
      gone?.addEventListener('abort', go, { once: true })
    })
  }
  if (!--run.asks) run.timer = setTimeout(() => end(key, run), silence)
  if (!run.reply || gone?.aborted) return { ...run.now, seen: placeOf(run.now) }
  end(key, run) // told once: asking again counts again
  return { reply: run.reply }
}
function end(key, run) {
  clearTimeout(run.timer)
  run.left.abort()
  if (runs.get(key) === run) runs.delete(key)
  wake(run)
}
// Stop was pressed, or the page was left.
export function stopCount(id, chapter) {
  const key = nameOf(id, chapter)
  if (runs.has(key)) end(key, runs.get(key))
}

// ----- The card's picture -----

// The bubble with some of the panel round it, the same as Anki Card Miner's own manga cards.
export function around([l, t, r, b]) {
  const grow = Math.max(r - l, b - t) * 0.6
  return [Math.max(0, l - grow), Math.max(0, t - grow), Math.min(1, r + grow), Math.min(1, b + grow)]
}

// The bubble a word is said in, looked for in what's been read: { chapter, page, box }, or null. One where it isn't part of a
// longer kanji word comes first. A word that changes its end (食べる) is looked for without it.
export function whereSaid(id, chapters, word) {
  const stem = word.length > 1 && /[一-鿿々][ぁ-ゖ]+$/.test(word) ? word.slice(0, -1) : word
  const alone = new RegExp(`(?<![一-鿿々])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![一-鿿々])`)
  let inside = null
  for (const chapter of chapters) {
    for (const [page, bubbles] of (textOf(id, chapter)?.pages || []).entries()) {
      for (const { text, box } of bubbles || []) {
        if (!box || !text.includes(stem)) continue
        if (alone.test(text)) return { chapter, page, box }
        inside ||= { chapter, page, box }
      }
    }
  }
  return inside
}
// Cards added before their chapter was read get its panel now. Anki Card Miner only gives, and only changes, this manga's
// cards that have no picture.
let filling = null
export function fillPictures(id, chapters, { findPages = chapterPages, picture = pagePicture, crop = player.cropPicture } = {}) {
  filling ||= (async () => {
    const { cards = [] } = await miner.words('/manga-cards', { mediaId: Number(id) }, 20000)
    let done = 0
    for (const { note: card, word } of cards) {
      const at = whereSaid(id, chapters, word)
      const pages = at && await findPages(id, at.chapter, true)
      if (!pages || howMany(pages) !== textOf(id, at.chapter)?.of) continue
      const cut = await crop(await picture(pages, at.page), around(at.box))
      if (cut && !(await miner.words('/manga-card-picture', { mediaId: Number(id), note: card, picture: cut }, 20000)).error) done++
    }
    if (done) note(`words: ${done} cards got their panel`)
  })().catch((error) => note(`words: cards' pictures stopped: ${error.message}`)).finally(() => { filling = null })
  return filling
}

// Where a word was found, for Claude to look at (wordcheck.js): { text, surface, picture }, or null for one that's only in a word
// list, which people typed from the page.
export async function bubble(id, chapter, found, options) {
  const cut = still(id, chapter, found.word, options)
  if (!cut && textOf(id, chapter)?.list) return null
  const { text, surface } = { ...found, ...cut?.said }
  return { text, surface, picture: (await cut?.still())?.picture }
}

// + on one word of a list. Claude sees its bubble first, if it hasn't: about ten seconds, and never for the goal's chapter.
export async function add(id, chapter, word, title) {
  const found = words.last(id, chapter)?.words.find((w) => w.word === word)
  for (let tries = 0; found && tries < 2 && !wordcheck.isOff() && !wordcheck.checked(id, found); tries++) await wordcheck.look(id, title, [found], (w) => bubble(id, chapter, w))
  if (found && !wordcheck.isOff() && !wordcheck.sure(id, found)) return { error: wordcheck.checked(id, found) ? `${word} was misread: it isn't on that page, so it wasn't added.` : `Claude couldn't check ${word} on its page just now.` }
  return words.add(id, chapter, word, title, still(id, chapter, word))
}

// For words.add: something that cuts the bubble a word was said in, or null when this isn't a chapter that was read.
// A word list has no pages, so for a volume counted from one it's looked for in its chapters that have been read; `said` is
// then the bubble it was found in.
export function still(id, chapter, word, { findPages = chapterPages, picture = pagePicture, chaptersIn = volumeChapters } = {}) {
  const text = textOf(id, chapter)
  if (!text) return null
  if (text.list) {
    for (const each of isVolume(chapter) ? chaptersIn(id, chapter.slice(1)) : []) {
      const found = !textOf(id, each)?.list && words.last(id, each)?.words.find((w) => w.word === word)
      const cut = found && still(id, each, word, { findPages, picture })
      if (cut) return { ...cut, said: { surface: found.surface, text: forCard(id, each, found).text || found.text } }
    }
    return null
  }
  return {
    key: `manga-${nameOf(id, chapter)}`,
    still: async () => {
      let n = words.last(id, chapter)?.words.find((w) => w.word === word)?.start
      for (const each of text.chapters || [chapter]) {
        const part = textOf(id, each)
        const at = part ? part.pages.findIndex((page) => n < (page || []).length || ((n -= (page || []).length), false)) : -1
        if (at < 0) continue // in a later chapter
        const pages = await findPages(id, each, true)
        if (!pages || howMany(pages) !== part.of) return null // not the pages that were read
        const cut = await player.cropPicture(await picture(pages, at), around(part.pages[at][n].box))
        return cut && { picture: cut }
      }
      return null
    },
  }
}
