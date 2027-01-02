// The grammar of a manga chapter, beside its words. Anki Card Miner has Claude find it and look at every point twice more in its own
// speech bubble (its twice.py): only what those agree on is ever kept here as a point. Found once when asked for, and kept. Once you
// have asked, the chapter your goal moves to is found by itself too. Cards are only made by pressing Add: a few a day, the same new day as the words.
import { loadFile, saveFile } from './store.js'
import * as miner from './miner.js'
import * as words from './words.js'
import * as newday from './newday.js'
import { textOf, isVolume } from './mangatext.js'
import { chapterPages, firstPage, howMany, pagePicture } from './chapterpages.js'
import * as player from './player.js'
import { note } from './log.js'

const PER_DAY = 5
const MAIN = 3 // used this often, a point is one of the chapter's main ones: the ones to know before reading it
const MAIN_LEAST = 10 // and the most used ones of a short chapter
const AT_ONCE = 30 // points looked at in one go
const FILE = 'grammar.json'
// chapters: '30011-1' -> { title, found, points, done }. found: all of the chapter's points, most used first. points: what became of the first
// so many of them, each a note to show or { out }. known: ones you ticked. added: cards made here, { key, note, at, daily }.
const kept = { chapters: {}, known: [], added: [], asked: false, ...loadFile(FILE, {}) }
const save = () => saveFile(FILE, kept)
const nameOf = (id, chapter) => `${Number(id)}-${Number(chapter)}`
// The same point is the same however it's written: 〜ている, ～ている and ている.
const keyOf = (pattern) => pattern.replace(/[〜～~\-・…\s]/g, '')

// The chapter's speech bubbles in order, once every page has been read: [{ page, box, text }], or null.
function bubbles(id, chapter) {
  const text = isVolume(chapter) ? null : textOf(id, chapter)
  if (!text || text.list || text.pages.length < text.of) return null
  return text.pages.flatMap((page, n) => (page || []).map((b) => ({ ...b, page: n })))
}
const grown = ([l, t, r, b], by) => { const more = Math.max(r - l, b - t) * by; return [Math.max(0, l - more), Math.max(0, t - more), Math.min(1, r + more), Math.min(1, b + more)] }
async function cut(id, chapter, bubble, by) {
  const pages = await chapterPages(id, chapter, true)
  return pages && howMany(pages) === textOf(id, chapter)?.of ? player.cropPicture(await pagePicture(pages, bubble.page), grown(bubble.box, by)) : null
}

// ----- Finding it -----

let running = null // { name, all, at }
let notBefore = 0 // after a failure
let off = false
let problem = null // why the last one you pressed for stopped: { name, text }
// Opens Anki Card Miner if it's closed (Anki opens with it). Returns what went wrong, if anything did.
async function opened() {
  const reply = await miner.openProgram()
  for (const from = Date.now(); !reply.error && !await miner.isOpen() && Date.now() - from < 60000;) await new Promise((resolve) => setTimeout(resolve, 1000))
  return reply.error || (await miner.isOpen() ? '' : "Anki Card Miner didn't open.")
}
const stop = (why) => Object.assign(new Error(why), { why })
// Claude takes minutes, so Anki Card Miner answers "working" until it's there, and the same ask again gets it.
async function ask(route, body) {
  for (const from = Date.now(); ;) {
    const reply = words.on() ? await miner.words(route, body, 60000) : { off: true }
    off = Boolean(reply.off || reply.old)
    if (off) throw stop('off')
    if (/reach Anki/.test(reply.error) && running.pressed && Date.now() - from < 60000) { await new Promise((resolve) => setTimeout(resolve, 2000)); continue } // still opening
    if (reply.error) throw stop(reply.error)
    if (!reply.working) return reply
  }
}
async function look(id, chapter, title) {
  const name = nameOf(id, chapter)
  const all = bubbles(id, chapter)
  const before = [...new Map(Object.entries(kept.chapters).filter(([n]) => n !== name).flatMap(([, c]) => c.points.filter((p) => !p.out)).map((p) => [p.key, p])).values()]
  if (!kept.chapters[name]) {
    const { points } = await ask('/manga-grammar', { title, chapter: Number(chapter), bubbles: all.map((b) => b.text), before: before.map(({ pattern, meaning }) => ({ pattern, meaning })) })
    if (!points.length) throw stop('nothing found')
    kept.chapters[name] = { title, found: points.map(({ before: n, ...p }) => ({ ...p, ...(before[n] ? { key: before[n].key } : {}) })), points: [], done: false }
    save()
  }
  const now = kept.chapters[name]
  while (!now.done) {
    Object.assign(running, { all: now.found.length, at: now.points.length })
    const some = now.found.slice(now.points.length, now.points.length + AT_ONCE)
    const sent = []
    for (const { key, ...p } of some) {
      const picture = await cut(id, chapter, all[p.bubble], 0.35)
      if (!picture) throw stop('no pages')
      sent.push({ ...p, picture })
    }
    const { notes } = await ask('/manga-grammar-check', { title, points: sent })
    now.points.push(...some.map((p, n) => (notes[n]?.pattern ? { ...notes[n], key: p.key || keyOf(notes[n].pattern), in_line: p.in_line, bubble: p.bubble, uses: p.uses } : { out: notes[n]?.out || 'no answer' })))
    now.done = now.points.length >= now.found.length
    save()
  }
  note(`grammar: a chapter's ${now.found.length} points looked at, ${now.points.filter((p) => !p.out).length} kept`)
}
// Finds a chapter's grammar, if it hasn't any yet. pressed: asked for by hand, so a failure isn't waited out.
export function find(id, chapter, title, pressed = false) {
  if (pressed && !kept.asked) { kept.asked = true; save() }
  if (running || !kept.asked || kept.chapters[nameOf(id, chapter)]?.done || !bubbles(id, chapter)?.length || !words.on() || (!pressed && Date.now() < notBefore)) return
  const name = nameOf(id, chapter)
  running = { name, all: 0, at: 0, pressed }
  problem = null
  if (pressed) notBefore = 0
  const start = async () => {
    const wrong = pressed && await opened()
    if (wrong) throw stop(wrong)
    await look(id, chapter, title)
  }
  start().catch((error) => {
    notBefore = Date.now() + 600000
    problem = { name, text: error.why === 'off' ? '' : error.why === 'no pages' ? "The chapter's pages aren't on this PC any more" : error.why || "Couldn't finish that" }
    note(`grammar: stopped (${error.why || error.message})`)
  }).finally(() => { running = null })
}

// ----- What's shown -----

const addedToday = () => kept.added.filter((a) => a.daily && a.at >= newday.began())
const canUndo = new Set() // notes added since Kotatsu was opened: Anki Card Miner takes back no others
function pointsOf(id, chapter) {
  const seen = new Set()
  return (kept.chapters[nameOf(id, chapter)]?.points || []).filter((p) => !p.out && !seen.has(p.key) && seen.add(p.key))
}
// state: 'none' (its pages haven't been read), 'find' (not looked for yet), 'working' or 'ready'. learn: the ones to learn, most used
// first, and have: the ones you know or have a card for. next: the ones Add adds now, or shows until it can. again: when it can.
export function list(id, chapter) {
  const name = nameOf(id, chapter)
  const now = kept.chapters[name]
  const working = running?.name === name
  if (!words.on() || (!now && !bubbles(id, chapter)?.length)) return { state: 'none' }
  const from = firstPage(id, Number(chapter))
  const places = bubbles(id, chapter) || []
  const made = new Map(kept.added.map((a) => [a.key, a]))
  const all = pointsOf(id, chapter).map(({ bubble, card, reference, ...p }, n) => ({
    ...p, bubble, main: p.uses >= MAIN || n < MAIN_LEAST, page: places[bubble] ? from + places[bubble].page : null, near: card?.kind === 'near' ? { front: card.front, back: card.back } : null,
    added: made.has(p.key), undo: canUndo.has(made.get(p.key)?.note), known: card?.kind === 'have' || kept.known.includes(p.key), ticked: kept.known.includes(p.key),
  }))
  const learn = all.filter((p) => !p.added && !p.known)
  const today = addedToday()
  const full = today.length >= PER_DAY
  return {
    state: working ? 'working' : now?.done || (now && !learn.length && now.points.length) ? 'ready' : 'find', at: running?.at || 0, of: running?.all || 0, off, problem: problem?.name === name ? problem.text : '', total: all.length, main: all.filter((p) => p.main).length,
    learn, have: all.filter((p) => p.added || p.known), next: learn.slice(0, full ? PER_DAY : PER_DAY - today.length).map((p) => p.key),
    today: today.length, again: full && learn.length ? newday.next() : null, undo: today.some((a) => canUndo.has(a.note)),
  }
}
export async function picture(id, chapter, n) {
  const at = bubbles(id, chapter)?.[Number(n)]
  const found = at && await cut(id, chapter, at, 0.04)
  return found && Buffer.from(found, 'base64')
}

// ----- Pressed -----

// Anki Card Miner hears of it too, so its own Find grammar shows the point as known.
export async function know(key, known) {
  kept.known = [...kept.known.filter((k) => k !== key), ...(known ? [key] : [])]
  save()
  await miner.words('/word-known', { word: `grammar:${key}`, known }, 15000)
}
let busy = Promise.resolve()
const inTurn = (job) => { const mine = busy.then(job); busy = mine.catch(() => {}); return mine }
// keys: the ones on screen when Add was pressed. daily: the day's five; one added with its own + isn't counted.
export const add = (id, chapter, keys, title, daily) => inTurn(async () => {
  const wrong = await opened()
  if (wrong) return { error: wrong }
  for (const key of keys) {
    const { learn } = list(id, chapter)
    const p = learn?.find((each) => each.key === key)
    if (!p || (daily && addedToday().length >= PER_DAY)) continue
    const at = bubbles(id, chapter)?.[p.bubble]
    const reply = await miner.words('/grammar-card', { title, mediaId: Number(id), pattern: p.pattern, in_line: p.in_line, meaning: p.meaning, how: p.how, explanation: p.explanation, english: p.english,
      text: p.printed, picture: at && await cut(id, chapter, at, 0.6).catch(() => null) }, 60000)
    if (reply.error || !reply.note) return { error: reply.error || "Anki didn't take it." }
    kept.added.push({ key, note: reply.note, at: Date.now(), daily })
    canUndo.add(reply.note)
    save()
  }
  return {}
})
// key: one of them, or none for all of today's.
export const undo = (key) => inTurn(async () => {
  for (const a of kept.added.filter((each) => canUndo.has(each.note) && (key ? each.key === key : each.daily && each.at >= newday.began())).reverse()) {
    const reply = await miner.words('/word-card-undo', { note: a.note }, 60000)
    if (reply.error) return { error: reply.error }
    kept.added = kept.added.filter((each) => each !== a)
    canUndo.delete(a.note)
    save()
  }
  return {}
})
