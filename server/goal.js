// The one thing whose words you're learning, a few at a time: a manga chapter or volume. A chapter is the short-term goal: the
// volume you had stays behind it (`then`). Once the chapter's words are done the volume's next chapter is the goal, and after
// the last one the volume itself. Which one, how many at a time and what was
// added last are kept in goal.json; its words are the count's (words.js), and each card is made the same way as with +.
import { loadFile, saveFile } from './store.js'
import * as words from './words.js'
import * as mangawords from './mangawords.js'
import * as wordcheck from './wordcheck.js'
import * as miner from './miner.js'
import { isVolume, partOf } from './mangatext.js'
import { volumeChapters, volumeOf } from './chapterpages.js'

const MOST = 20 // at a time
const WAIT = 6 * 3600000 // from the last ones added to the next
const SPARE = 12 // ready to take the place of ones you know
let kept = { goal: null, perDay: 5, ...loadFile('goal.json', {}) }
const save = (changed) => { kept = { ...kept, ...changed }; saveFile('goal.json', kept) }
const today = () => new Date(Date.now() - 4 * 3600000).toLocaleDateString('sv')
// When the last of them went in. Kept by the day before 0.2.38, so then from the cards: Anki numbers them by when they were made.
const addedAt = (goal) => goal.at ?? Math.max(0, ...goal.added.map((w) => w.note).filter((n) => n > 1e12))
const waiting = (goal) => Date.now() - addedAt(goal) < WAIT
// One taken back with its own Undo is in the count again.
const addedNow = () => {
  const { goal } = kept
  if (!goal || !waiting(goal)) return []
  const back = new Set(words.last(goal.id, goal.part)?.words.map((w) => w.word))
  return goal.added.filter((w) => !back.has(w.word))
}
const brief = ({ word, reading, meaning }) => ({ word, reading, meaning })

// again: when the next ones can be added, once these all are. spare: the next ones after these. left: how many words there are still to learn. then: the goal waiting behind this one.
// The goal and its words now, or null: { id, part, title, perDay, most, total, known, own, about, added, next, undo }.
// added: the ones added in the last six hours; next: the ones Add would add now, or once the wait is over, most common first, without names and plain English. own: how many of the new
// words are only in this manga. Only ones Claude has seen on the page are in next. checking: there are fewer than there
// could be as it's still looking; unchecked: it should have and couldn't; sure: false without Claude.
export async function status() {
  forward()
  const { goal, perDay } = kept
  const count = goal && words.last(goal.id, goal.part)
  if (!count) return null
  const added = addedNow()
  if (await miner.isOpen()) { recount(goal); ahead(goal, count.words); mangawords.readAhead(goal.id, goal.part, () => same(goal)) }
  else mangawords.sortKept(goal.id, goal.part).catch(() => {})
  const learn = wordcheck.daily(goal.id, count.words)
  const all = added.length >= perDay // then the next ones show already, to look through before they can be added
  const wanted = all ? perDay : perDay - added.length
  const sure = offered(goal.id, learn)
  const next = sure.slice(0, wanted)
  const waits = !wordcheck.isOff() && next.length < wanted && learn.some((w) => !wordcheck.checked(goal.id, w))
  return {
    id: goal.id, part: goal.part, title: goal.title, perDay, most: MOST, total: count.total, known: count.known, own: wordcheck.ownOf(goal.id, count.words), about: count.about,
    left: learn.length, then: goal.then ? { id: goal.then.id, part: goal.then.part, title: goal.then.title, inside: inside(goal) } : null,
    again: all && learn.length ? addedAt(goal) + WAIT : null,
    added: added.map(brief), next: next.map(brief), spare: sure.slice(wanted, wanted + SPARE).map(brief),
    checking: waits && wordcheck.isRunning(), unchecked: waits && !wordcheck.isRunning(), sure: !wordcheck.isOff(),
    undo: added.some((w) => words.canUndo(goal.id, goal.part, w.word)),
  }
}
// Whether a chapter is in the volume behind it.
const inside = (goal) => Boolean(goal.then) && goal.then.id === goal.id && goal.then.part === `v${volumeOf(goal.id, goal.part)}`
// Six hours after a chapter's last words: on to the next one that has some, or the goal behind it.
function forward() {
  const { goal } = kept
  if (!goal?.then || waiting(goal) || Date.now() - (goal.from || 0) < WAIT) return
  const count = words.last(goal.id, goal.part)
  if (!count || wordcheck.daily(goal.id, count.words).length) return
  for (const part of inside(goal) ? volumeChapters(goal.id, goal.then.part.slice(1)) : []) {
    if (part <= goal.part) continue
    const next = words.last(goal.id, part)
    if (!next) { if (mangawords.canRead(goal.id, part)) return; continue } // not read yet: it's being read behind this
    if (wordcheck.daily(goal.id, next.words).length) return save({ goal: { ...goal, part, since: today(), from: Date.now(), at: 0, added: [] } })
  }
  save({ goal: goal.then })
}
// Without Claude there's only the dictionary to go by, so then every one is offered.
const offered = (id, list) => (wordcheck.isOff() ? list : list.filter((w) => wordcheck.sure(id, w)))
// Claude looks at three days' words at once, before they're needed, and again when tomorrow's aren't all looked at. A chapter
// has few enough to go on until it has seen every one, so any of them can be added at once.
function ahead({ id, part, title }, list) {
  const left = (days = Infinity) => wordcheck.daily(id, list).slice(0, kept.perDay * days).filter((w) => !wordcheck.checked(id, w))
  const todo = left()
  const now = isVolume(part) ? left(3) : todo.slice(0, 36)
  if (isVolume(part) ? left(2).length : now.length) {
    const looked = wordcheck.look(id, title, now, (w) => mangawords.bubble(id, part, w))
    if (!isVolume(part)) looked.then(() => { if (left().length < todo.length && same({ id, part })) ahead({ id, part, title }, list) })
    return looked
  }
  // Then the rare ones, some at a time, to tell the manga's own words from everyday ones.
  wordcheck.look(id, title, wordcheck.unsorted(id, list).slice(0, 60))
  return Promise.resolve()
}
// Once a day behind what's shown, so words learned elsewhere leave it. From what's been read: no page is read again.
let counted = null
function recount({ id, part }) {
  const now = `${today()} ${id} ${part}`
  if (counted === now) return
  counted = now
  words.fresh(id, part, { linesFor: () => mangawords.newest(id, part) }).catch(() => {})
}

export function set(id, part, title) {
  if (!words.last(id, part)) return { error: 'Count its words first.' }
  const next = { id: Number(id), part: partOf(part), title: String(title || ''), since: today(), from: Date.now(), at: 0, added: [] }
  const { goal } = kept
  if (goal && same(next)) return
  const short = goal && !isVolume(goal.part)
  if (short && isVolume(part)) return save({ goal: { ...goal, then: next } })
  save({ goal: isVolume(part) ? next : { ...next, then: short ? goal.then : goal || undefined } })
}
// The one behind it can be stopped by itself. Otherwise it's the goal again.
export function stop(id, part) {
  const { goal } = kept
  const behind = goal?.then
  save({ goal: behind && behind.id === Number(id) && behind.part === partOf(part) ? { ...goal, then: undefined } : behind || null })
}
export const setPerDay = (count) => save({ perDay: Math.min(Math.max(Math.round(Number(count)) || 5, 1), MOST) })

// One press at a time. Each card is kept as it's made, so if Anki closes halfway the rest can be added later.
let busy = Promise.resolve()
function inTurn(job) {
  const mine = busy.then(job)
  busy = mine.catch(() => {})
  return mine
}
const same = (goal) => kept.goal?.id === goal.id && kept.goal.part === goal.part
// shown: the words on screen when Add was pressed, so it's those that are added.
export const add = (shown) => inTurn(async () => {
  const { goal } = kept
  // Closed: opened, minimised, as the Open button does.
  const opened = goal ? await miner.openProgram() : {}
  if (opened.error) return { did: [], error: opened.error }
  for (const from = Date.now(); goal && !await miner.isOpen() && Date.now() - from < 60000;) await new Promise((resolve) => setTimeout(resolve, 1000))
  const all = () => (goal && words.last(goal.id, goal.part)?.words) || []
  // Names are only known once Claude has looked, and the words after them need a look too.
  for (let tries = 0; tries < 3 && all().length && wordcheck.daily(goal.id, all()).slice(0, kept.perDay).some((w) => !wordcheck.checked(goal.id, w)); tries++) await ahead(goal, all())
  const list = goal ? offered(goal.id, wordcheck.daily(goal.id, all())).filter((w) => !shown?.length || shown.includes(w.word)) : []
  const did = []
  let problem = null
  let failed = 0
  for (const found of list) {
    if (!same(goal) || addedNow().length >= kept.perDay) break
    const reply = await words.add(goal.id, goal.part, found.word, goal.title, mangawords.still(goal.id, goal.part, found.word))
    if (reply.error) {
      problem = reply
      // One word Anki won't take is passed over. Closed, or several in a row, and it stops.
      if (reply.closed || /reach Anki|isn't open/.test(reply.error) || ++failed > 2) break
      continue
    }
    did.push(found.word)
    if (same(goal)) save({ goal: { ...kept.goal, at: Date.now(), added: [...addedNow(), { ...brief(found), note: reply.note }] } })
  }
  return { did, ...(problem && (failed > 2 || !did.length || addedNow().length < kept.perDay) ? { error: problem.error } : {}) }
})
// One of these words is known already, or that was a slip. The next new word takes its place, as the count no longer has it.
export async function know(word, known) {
  const { goal } = kept
  return goal ? words.mark(goal.id, goal.part, word, known) : { error: 'No goal is set.' }
}
export const noteOf = (id, part, word) => (kept.goal?.id === Number(id) && kept.goal.part === partOf(part) ? addedNow().find((w) => w.word === word)?.note : undefined)
export const undo = () => inTurn(async () => {
  const { goal } = kept
  const did = []
  for (const { word } of goal ? [...addedNow()].reverse() : []) {
    if (!words.canUndo(goal.id, goal.part, word)) continue
    const reply = await words.undoAdd(goal.id, goal.part, word)
    if (reply.error) return { did, error: reply.error }
    did.push(word)
    if (same(goal)) save({ goal: { ...kept.goal, added: addedNow().filter((w) => w.word !== word) } })
  }
  return { did }
})
