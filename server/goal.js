// The one thing whose words you're learning, a few a day: a manga chapter or volume. A chapter is the short-term goal: the
// volume you had stays behind it (`then`). Once the chapter's words are done the volume's next chapter is the goal, and after
// the last one the volume itself. Which one, how many a day and what was
// added today are kept in goal.json; its words are the count's (words.js), and each card is made the same way as with +.
import { loadFile, saveFile } from './store.js'
import * as words from './words.js'
import * as mangawords from './mangawords.js'
import * as wordcheck from './wordcheck.js'
import * as miner from './miner.js'
import { isVolume, partOf } from './mangatext.js'
import { volumeChapters, volumeOf } from './chapterpages.js'

const MOST = 20 // a day
let kept = { goal: null, perDay: 5, ...loadFile('goal.json', {}) }
const save = (changed) => { kept = { ...kept, ...changed }; saveFile('goal.json', kept) }
// The day it is in Anki, where a new one starts at 4 in the morning. Days missed never add up.
const today = () => new Date(Date.now() - 4 * 3600000).toLocaleDateString('sv')
// One taken back with its own Undo is in the count again.
const addedToday = () => {
  const { goal } = kept
  if (goal?.day !== today()) return []
  const back = new Set(words.last(goal.id, goal.part)?.words.map((w) => w.word))
  return goal.added.filter((w) => !back.has(w.word))
}
const brief = ({ word, reading, meaning }) => ({ word, reading, meaning })

// left: how many words there are still to learn. then: the goal waiting behind this one.
// The goal and today's words, or null: { id, part, title, perDay, most, total, known, own, about, added, next, undo }.
// added: the ones added today; next: the ones Add would add now, most common first, without names and plain English. own: how many of the new
// words are only in this manga. checking: Claude is looking
// at some of them; unchecked: it should have and couldn't.
export async function status() {
  forward()
  const { goal, perDay } = kept
  const count = goal && words.last(goal.id, goal.part)
  if (!count) return null
  const added = addedToday()
  if (await miner.isOpen()) { recount(goal); ahead(goal, count.words); mangawords.readAhead(goal.id, goal.part, () => same(goal)) }
  else mangawords.sortKept(goal.id, goal.part).catch(() => {})
  const learn = wordcheck.daily(goal.id, count.words)
  const next = learn.slice(0, Math.max(perDay - added.length, 0))
  const waits = next.some((w) => !wordcheck.checked(goal.id, w.word))
  return {
    id: goal.id, part: goal.part, title: goal.title, perDay, most: MOST, total: count.total, known: count.known, own: wordcheck.ownOf(goal.id, count.words), about: count.about,
    left: learn.length, then: goal.then ? { id: goal.then.id, part: goal.then.part, title: goal.then.title, inside: inside(goal) } : null,
    added: added.map(brief), next: next.map(brief),
    checking: waits && wordcheck.isRunning(), unchecked: waits && !wordcheck.isRunning() && !wordcheck.isOff(),
    undo: added.some((w) => words.canUndo(goal.id, goal.part, w.word)),
  }
}
// Whether a chapter is in the volume behind it.
const inside = (goal) => Boolean(goal.then) && goal.then.id === goal.id && goal.then.part === `v${volumeOf(goal.id, goal.part)}`
// The day after a chapter's last words: on to the next one that has some, or the goal behind it.
function forward() {
  const { goal } = kept
  if (!goal?.then || [goal.day, goal.since].includes(today())) return
  const count = words.last(goal.id, goal.part)
  if (!count || wordcheck.daily(goal.id, count.words).length) return
  for (const part of inside(goal) ? volumeChapters(goal.id, goal.then.part.slice(1)) : []) {
    if (part <= goal.part) continue
    const next = words.last(goal.id, part)
    if (!next) { if (mangawords.canRead(goal.id, part)) return; continue } // not read yet: it's being read behind this
    if (wordcheck.daily(goal.id, next.words).length) return save({ goal: { ...goal, part, since: today(), day: '', added: [] } })
  }
  save({ goal: goal.then })
}
// Claude looks at three days' words at once, before they're needed, and again when tomorrow's aren't all looked at.
function ahead({ id, title }, list) {
  const coming = wordcheck.daily(id, list).slice(0, kept.perDay * 3)
  const todo = coming.filter((w) => !wordcheck.checked(id, w.word))
  if (coming.slice(0, kept.perDay * 2).some((w) => !wordcheck.checked(id, w.word))) return wordcheck.look(id, title, todo)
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
  const next = { id: Number(id), part: partOf(part), title: String(title || ''), since: today(), day: '', added: [] }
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
export const add = () => inTurn(async () => {
  const { goal } = kept
  // Closed: opened, minimised, as the Open button does.
  const opened = goal ? await miner.openProgram() : {}
  if (opened.error) return { did: [], error: opened.error }
  for (const from = Date.now(); goal && !await miner.isOpen() && Date.now() - from < 60000;) await new Promise((resolve) => setTimeout(resolve, 1000))
  const all = () => (goal && words.last(goal.id, goal.part)?.words) || []
  // Names are only known once Claude has looked, and the words after them need a look too.
  for (let tries = 0; tries < 3 && all().length && wordcheck.daily(goal.id, all()).slice(0, kept.perDay).some((w) => !wordcheck.checked(goal.id, w.word)); tries++) await ahead(goal, all())
  const list = goal ? wordcheck.daily(goal.id, all()) : []
  const did = []
  let problem = null
  let failed = 0
  for (const found of list) {
    if (!same(goal) || addedToday().length >= kept.perDay) break
    const reply = await words.add(goal.id, goal.part, found.word, goal.title, mangawords.still(goal.id, goal.part, found.word))
    if (reply.error) {
      problem = reply
      // One word Anki won't take is passed over. Closed, or several in a row, and it stops.
      if (reply.closed || /reach Anki|isn't open/.test(reply.error) || ++failed > 2) break
      continue
    }
    did.push(found.word)
    if (same(goal)) save({ goal: { ...kept.goal, day: today(), added: [...addedToday(), { ...brief(found), note: reply.note }] } })
  }
  return { did, ...(problem && (failed > 2 || !did.length || addedToday().length < kept.perDay) ? { error: problem.error } : {}) }
})
// One of today's words is known already, or that was a slip. The next new word takes its place, as the count no longer has it.
export async function know(word, known) {
  const { goal } = kept
  return goal ? words.mark(goal.id, goal.part, word, known) : { error: 'No goal is set.' }
}
export const noteOf = (id, part, word) => (kept.goal?.id === Number(id) && kept.goal.part === partOf(part) ? addedToday().find((w) => w.word === word)?.note : undefined)
export const undo = () => inTurn(async () => {
  const { goal } = kept
  const did = []
  for (const { word } of goal ? [...addedToday()].reverse() : []) {
    if (!words.canUndo(goal.id, goal.part, word)) continue
    const reply = await words.undoAdd(goal.id, goal.part, word)
    if (reply.error) return { did, error: reply.error }
    did.push(word)
    if (same(goal)) save({ goal: { ...kept.goal, added: addedToday().filter((w) => w.word !== word) } })
  }
  return { did }
})
