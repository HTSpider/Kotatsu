// The words of an anime episode: how many you know, and the new ones to add to Anki or mark as known.
// Anki Card Miner does the counting (4 to 6 seconds an episode) and holds your deck; Kotatsu sends it the Japanese
// lines and keeps the last count of each episode, so it shows at once and while Anki Card Miner is closed.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { settings, loadFile, saveFile } from './store.js'
import { note } from './log.js'
import * as miner from './miner.js'
import * as player from './player.js'
import { about, forCard, partOf, ranksOf } from './mangatext.js'
import * as wordcheck from './wordcheck.js'

// Settings › Japanese learning. Off for everyone until it's switched on: then nothing is shown, counted or asked of Anki Card
// Miner. Everything about words, on any kind of page, goes by this one check, each time, so switching it works at once.
export const on = () => settings.japaneseWords === true
const NOTHING = { count: null, add: false, mark: false }
const OFF = { error: 'Japanese learning is off in Settings.' }
// Every request about words. Work already under way when it's switched off stops here.
const ask = (route, body, timeout) => (on() ? miner.words(route, body, timeout) : OFF)

// One small file per episode, kept for six months.
const FOLDER = path.join(app.getPath('userData'), 'words')
fs.mkdirSync(FOLDER, { recursive: true })
try {
  // A manga chapter's count and its text (mangatext.js) go together, once neither has been touched for that long.
  const files = fs.readdirSync(FOLDER).map((name) => ({ file: path.join(FOLDER, name), key: name.replace(/(\.text)?\.json$/, ''), at: fs.statSync(path.join(FOLDER, name)).mtimeMs }))
  const newest = new Map()
  for (const { key, at } of files) newest.set(key, Math.max(at, newest.get(key) || 0))
  for (const { file, key } of files) if (Date.now() - newest.get(key) > 180 * 86400000) fs.rmSync(file, { force: true })
} catch { /* next time */ }

const keyOf = (id, episode) => `${Number(id)}-${partOf(episode)}`
const fileOf = (key) => path.join(FOLDER, `${key}.json`)
function read(key) {
  try {
    const count = JSON.parse(fs.readFileSync(fileOf(key), 'utf8'))
    return Array.isArray(count.words) ? count : null
  } catch {
    return null
  }
}
function keep(key, count) {
  try {
    fs.writeFileSync(fileOf(key) + '.tmp', JSON.stringify(count))
    fs.renameSync(fileOf(key) + '.tmp', fileOf(key))
  } catch { /* counted again next time */ }
}
// The last count: { total, known, words } or null.
export const last = (id, episode) => (on() ? read(keyOf(id, episode)) : null)

export const totals = (id, episode) => numbers(last(id, episode))

// A count as it's shown: with each word's own reading and meaning in this manga, and `own` on the ones only it has.
export const shown = (id, count) => count && { ...count, words: wordcheck.grouped(id, count.words) }

// Every count kept for a show or manga: { 3: { total, known }, v1: ... }, for the picker beside the line.
export function counts(id) {
  const found = {}
  if (!on()) return found
  try {
    for (const name of fs.readdirSync(FOLDER)) {
      const [, show, part] = /^(\d+)-(v?\d+(?:\.\d+)?)\.json$/.exec(name) || []
      const count = Number(show) === Number(id) && read(`${show}-${part}`)
      if (count) found[part] = { total: count.total, known: count.known }
    }
  } catch { /* none */ }
  return found
}

// How many words were added and marked from these lists, ever. Only the two numbers are kept.
const made = loadFile('words-made.json', { added: 0, marked: 0 })
function tally(what, by) {
  made[what] = Math.max(0, made[what] + by)
  try { saveFile('words-made.json', made) } catch { /* next time */ }
  note(`words: ${made.added} added to Anki and ${made.marked} marked as known so far`)
}

// Takes a word out of a count, because you know it now, and gives back what putBack needs to undo that.
function take(count, word) {
  const at = count.words.findIndex((w) => w.word === word)
  if (at < 0) return null
  const [taken] = count.words.splice(at, 1)
  count.known++
  return { taken, at }
}
function putBack(count, { taken, at }) {
  if (count.words.some((w) => w.word === taken.word)) return
  count.words.splice(at, 0, taken)
  count.known--
}

// A chapter's words are in its volume too: dealt with in one, a word leaves the other counts kept for the same title, and
// comes back to them with Undo.
const elsewhere = new Map() // episode and word -> [{ key, back }]
function spread(key, word) {
  const [show] = key.split('-')
  const from = []
  for (const part of Object.keys(counts(show))) {
    const other = `${show}-${part}`
    const count = other !== key && read(other)
    const back = count && take(count, word)
    if (!back) continue
    keep(other, count)
    from.push({ key: other, back })
  }
  elsewhere.set(`${key} ${word}`, from)
}
function gather(key, word) {
  for (const { key: other, back } of elsewhere.get(`${key} ${word}`) || []) {
    const count = read(other)
    if (count) { putBack(count, back); keep(other, count) }
  }
  elsewhere.delete(`${key} ${word}`)
}

// Most common in Japanese first: those are worth the most outside this manga.
const byRank = (list, rankOf) => list.map((w) => ({ ...w, rank: rankOf(w) || null })).sort((a, b) => (a.rank || Infinity) - (b.rank || Infinity) || 0)
// The same for a count kept from before its words had that.
export function sortKept(id, episode) {
  const ranks = ranksOf(id)
  const count = ranks && last(id, episode)
  if (count) keep(keyOf(id, episode), { ...count, words: byRank(count.words, (w) => ranks.get(w.word)) })
}

// ----- Counting -----

const counting = new Map() // episode -> the count under way
// Words added, marked or undone while a count is under way: Anki Card Miner may have looked at them before that, so
// they're put right in what it answers.
const changes = []

// A new count: { count, add, mark, unavailable }. `add` and `mark` say whether + and the tick can work right now.
// `unavailable`: why nothing new could be counted, beside the last count if there is one. 'closed' and 'old' are Anki Card
// Miner, 'anki' is Anki itself, 'empty' is no Japanese to count, 'error' anything else. linesFor can add its own by throwing
// an error with a `why` (see /fresh in server.js). renderer/words.js has the words for each.
// linesFor(wanted) gives the episode's Japanese lines (wanted(): whether anyone still waits for them); laterTexts() the
// Japanese of later episodes that's on this PC.
// signal: aborted once whoever asked has left the page. A count nobody waits for any more is never asked for.
export async function fresh(id, episode, { linesFor, laterTexts = async () => [], signal = null }) {
  if (!on()) return NOTHING
  const key = keyOf(id, episode)
  for (;;) {
    if (!counting.has(key)) {
      const askers = new Set()
      const wanted = () => [...askers].some((s) => !s?.aborted)
      const reply = countNow(id, episode, linesFor, laterTexts, wanted).finally(() => {
        counting.delete(key)
        if (!counting.size) changes.length = 0
      })
      counting.set(key, { askers, reply })
    }
    const { askers, reply } = counting.get(key)
    askers.add(signal)
    const answer = await reply
    if (answer || signal?.aborted) return answer // none: it was dropped just before this page came back to it
  }
}

// Anki Card Miner counts one episode at a time and finishes one it has started, whoever has left. So it's asked for one
// at a time, and the ones waiting can still be dropped.
let turn = Promise.resolve()
function inTurn(job) {
  const mine = turn.then(job)
  turn = mine.catch(() => {})
  return mine
}

const since = (at) => `${((Date.now() - at) / 1000).toFixed(1)}s`

async function countNow(id, episode, linesFor, laterTexts, wanted) {
  const key = keyOf(id, episode)
  const start = Date.now()
  const lines = await linesFor(wanted)
  const subtitles = since(start)
  const queued = Date.now()
  if (!on()) return NOTHING
  if (!lines.length) {
    const open = Boolean(read(key)) && await miner.isOpen()
    return { count: read(key), add: open, mark: open, unavailable: 'empty' }
  }
  let from = 0
  let began = 0
  let waited = ''
  let later = null // { texts }, once they've been read
  const reply = await inTurn(async () => {
    if (!wanted()) return null
    // Closed is known in a moment this way; Windows takes 2 seconds to refuse a request.
    if (on() && !await miner.isOpen()) return { error: "Anki Card Miner isn't open.", closed: true }
    from = changes.length
    waited = since(queued)
    began = Date.now()
    // Read alongside the count, never waited for: a show with many episodes here can take longer than the count itself.
    later = { reading: laterTexts().catch(() => []).then((texts) => { later.texts = texts; later.took = since(began) }) }
    return ask('/words', { lines }, 180000) // a manga volume is several episodes' worth
  })
  if (!on()) return NOTHING // switched off meanwhile
  if (!reply) return null
  if (reply.old) return { ...NOTHING, unavailable: 'old' }
  // Closed: the last count without + or the tick. Open but not able to count (Anki isn't ready, say): no +.
  if (reply.error || !Array.isArray(reply.words)) {
    const closed = Boolean(reply.closed) && !await miner.isOpen() // open, but with an answer that can't be read: not closed
    return { count: read(key), add: false, mark: !closed, unavailable: closed ? 'closed' : /reach Anki/.test(reply.error) ? 'anki' : 'error' }
  }
  const took = since(began)
  // Most used first, as Anki Card Miner sends them, with the ones that come back in later episodes in front.
  // From a word list each word is there once, with how many times it's said.
  if (lines[0]?.times) reply.words.sort((a, b) => (lines[b.start]?.times || 0) - (lines[a.start]?.times || 0))
  const ranks = lines[0]?.rank === undefined ? ranksOf(id) : null
  if (ranks || lines[0]?.rank !== undefined) reply.words = byRank(reply.words, (w) => (ranks ? ranks.get(w.word) : lines[w.start]?.rank))
  const inOrder = (list) => { const again = comingBack(id, episode, later.texts || []); return [...list.filter(again), ...list.filter((w) => !again(w))] }
  const count = { total: reply.total, known: reply.known, words: inOrder(reply.words), ...about(id, episode) }
  for (const change of changes.slice(from)) {
    if (change.key !== key) continue
    if (change.known) take(count, change.word)
    else if (change.back) putBack(count, change.back)
  }
  keep(key, count)
  note(`words: ${count.about || count.from ? 'a manga' : 'an episode'}'s ${reply.total} counted in ${since(start)} (${count.about || count.from ? 'its words' : 'subtitles'} ${subtitles}, waiting ${waited}, Anki Card Miner ${took}, later episodes ${later.took || 'still being read'})`)
  // Too late for this answer: the kept count is put in their order, for the next time the list is opened.
  if (!later.texts) {
    later.reading.then(() => {
      const kept = on() && read(key)
      if (kept) keep(key, { ...kept, words: inOrder(kept.words) })
      note(`words: later episodes took ${later.took}`)
    })
  }
  return { count, add: true, mark: true }
}

// Whether a word is said in a later episode too, going only by what's already here: later episodes counted before, and
// Japanese subtitles beside later episodes on this PC. Nothing is downloaded for it.
function comingBack(id, episode, texts) {
  const later = new Set()
  try {
    for (const name of fs.readdirSync(FOLDER)) {
      const [, show, n] = /^(\d+)-(\d+(?:\.\d+)?)\.json$/.exec(name) || []
      if (Number(show) === Number(id) && Number(n) > Number(episode)) for (const w of read(`${show}-${n}`)?.words || []) later.add(w.word)
    }
  } catch { /* none */ }
  const text = texts.join('\n')
  return (w) => later.has(w.word) || (w.word.length > 1 && text.includes(w.word)) || (w.surface?.length > 1 && text.includes(w.surface))
}

// ----- The tick -----

const numbers = (count) => (count ? { total: count.total, known: count.known, ...(count.about ? { about: true } : {}) } : null)
const marked = new Map() // episode and word -> what putBack needs

// Marks a word as known, or undoes that. `changed` false: it was that way already, so there's nothing to undo (undoing
// would forget a word you knew before).
export async function mark(id, episode, word, known) {
  const key = keyOf(id, episode)
  const reply = await ask('/word-known', { word, known }, 15000)
  if (reply.error) return reply
  const count = read(key)
  const back = known ? null : marked.get(`${key} ${word}`)
  if (known) {
    const taken = count && take(count, word)
    if (taken) marked.set(`${key} ${word}`, taken)
  } else if (count && back) putBack(count, back)
  if (count) keep(key, count)
  if (known) spread(key, word)
  else gather(key, word)
  changes.push({ key, word, known, back })
  if (reply.changed) tally('marked', known ? 1 : -1)
  return { known, changed: Boolean(reply.changed), count: numbers(count) }
}

// ----- + -----

const adding = new Map() // episode and word -> the card under way, so pressing twice makes one
const cards = new Map() // episode and word -> { note, back }: the card made, and what putBack needs
export function add(id, episode, word, title, video) {
  const key = `${keyOf(id, episode)} ${word}`
  if (!adding.has(key)) adding.set(key, addNow(id, episode, word, title, video).finally(() => adding.delete(key)))
  return adding.get(key)
}

// video: the episode while it's open in the player, { key, input, info, cues, have }, or null.
async function addNow(id, episode, word, title, video) {
  if (!on()) return OFF // before any picture is cut
  const key = keyOf(id, episode)
  const found = read(key)?.words.find((w) => w.word === word)
  if (!found) return { error: "That word isn't in the list any more." }
  const clip = video ? await cut(video, found.text) : null
  const reply = await ask('/word-card', {
    word: found.word, reading: found.reading, surface: found.surface, text: found.text, title, mediaId: Number(id),
    ...(clip?.english ? { english: clip.english } : {}),
    ...(clip ? { picture: clip.picture } : {}),
    ...(clip?.audio ? { audio: clip.audio } : {}),
    ...forCard(id, episode, found),
    ...wordcheck.own(id, word), // its reading and meaning in this manga, when the dictionary's are wrong
    ...video?.said, // from a word list, but said in a chapter that's been read
    ...wordcheck.printed(id, found), // as Claude read it from the page
  }, 60000)
  if (reply.error) return reply
  const count = read(key)
  const taken = count && take(count, word)
  if (count) keep(key, count)
  spread(key, word)
  // Not taken: a new count came in meanwhile and already has it as known.
  cards.set(`${key} ${word}`, { note: reply.note, back: taken || { taken: found, at: 0 } })
  changes.push({ key, word, known: true })
  tally('added', 1)
  return { ok: true, note: reply.note, pictured: Boolean(clip), count: numbers(count) }
}

// The card + made for a word, for View in Anki. Only known since Kotatsu was opened; a goal keeps its own (goal.js).
export const noteOf = (id, episode, word) => cards.get(`${keyOf(id, episode)} ${word}`)?.note
// Whether that card can still be taken back: only since Kotatsu was opened.
export const canUndo = (id, episode, word) => cards.has(`${keyOf(id, episode)} ${word}`)

// Takes the card + made out of Anki again. Pressed on the page and in the player at once, it's asked for once.
const undoing = new Map()
export function undoAdd(id, episode, word) {
  const key = `${keyOf(id, episode)} ${word}`
  if (!undoing.has(key)) undoing.set(key, undoAddNow(id, episode, word).finally(() => undoing.delete(key)))
  return undoing.get(key)
}

async function undoAddNow(id, episode, word) {
  const key = keyOf(id, episode)
  await adding.get(`${key} ${word}`) // never while the card is still being made
  const card = cards.get(`${key} ${word}`)
  if (!card) return { error: "That card wasn't just added from an episode." }
  const reply = await ask('/word-card-undo', { note: card.note }, 60000)
  if (reply.error) return reply
  cards.delete(`${key} ${word}`)
  const count = read(key)
  if (count) { putBack(count, card.back); keep(key, count) }
  gather(key, word)
  changes.push({ key, word, known: false, back: card.back })
  tally('added', -1)
  return { ok: true, count: numbers(count) }
}

// Picture and sound being cut from an open video. Closing the video waits for these before its stream goes.
const cuts = new Map() // video key -> Set of promises
export const cutting = (videoKey) => (cuts.has(videoKey) ? Promise.all(cuts.get(videoKey)) : null)

// Never fails and never takes more than 10 seconds: null means a card with the word and sentence only.
function cut(video, text) {
  let timer
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, 10000, null) })
  const work = Promise.race([cutNow(video, text).catch(() => null), limit]).finally(() => clearTimeout(timer))
  if (!cuts.has(video.key)) cuts.set(video.key, new Set())
  const mine = cuts.get(video.key)
  mine.add(work)
  work.finally(() => {
    mine.delete(work)
    if (!mine.size) cuts.delete(video.key)
  })
  return work
}

async function cutNow(video, text) {
  if (video.still) return video.still() // a manga bubble
  const cues = video.cues?.ja || []
  const cue = lineOf(cues, text)
  if (!cue) return null
  const info = await video.info
  const span = clipSpan(cues, cue)
  // Only a part that has already downloaded: fetching one from further on would take speed from what you're watching.
  const [here] = info.duration ? await video.have([[span.start / info.duration - 0.01, span.end / info.duration + 0.01]]) : [false]
  if (!here) return null
  const japanese = info.audio.find((a) => /^(jpn|ja|jp)$/.test(a.language))
  const clip = await player.lineClip(video.input, { ...span, at: (cue.start + cue.end) / 2 }, (japanese || info.audio[0])?.n ?? null)
  return clip && { ...clip, english: miner.linesBetween(video.cues.en || [], cue.start, cue.end) }
}

// The line a word was said in, among the player's lines. Its time is taken from there, not from the count: the player
// moves lines from Jimaku to fit the video. Speaker names, readings and spaces don't matter.
const bare = (text) => String(text).replace(/[（(][^（）()]*[)）]/g, '').replace(/\s/g, '')
export function lineOf(cues, text) {
  const wanted = bare(text)
  if (!wanted) return null
  return cues.find((c) => bare(c.text) === wanted) || (wanted.length >= 4 && cues.find((c) => bare(c.text).includes(wanted))) || null
}

// From a little before the line to a little after, without running into the lines either side (the same as Anki Card Miner).
export function clipSpan(cues, cue) {
  const at = cues.indexOf(cue)
  const before = cues[at - 1]
  const after = cues[at + 1]
  let start = cue.start - 0.3
  let end = cue.end + 0.5
  if (before) start = Math.max(start, Math.min(before.end, cue.start))
  if (after) end = Math.min(end, Math.max(after.start - 0.05, cue.end))
  return { start: Math.max(start, 0), end }
}
