// The one thing whose words you're learning, a few a day: a manga chapter or volume. Which one, how many a day and what was
// added today are kept in goal.json; its words are the count's (words.js), and each card is made the same way as with +.
import { loadFile, saveFile } from './store.js'
import * as words from './words.js'
import * as mangawords from './mangawords.js'
import * as miner from './miner.js'
import { partOf } from './mangatext.js'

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

// The goal and today's words, or null: { id, part, title, perDay, most, total, known, about, added, next, undo }.
// added: the ones added today; next: the ones Add would add now, most used first.
export async function status() {
  const { goal, perDay } = kept
  const count = goal && words.last(goal.id, goal.part)
  if (!count) return null
  const added = addedToday()
  if (await miner.isOpen()) recount(goal)
  return {
    id: goal.id, part: goal.part, title: goal.title, perDay, most: MOST, total: count.total, known: count.known, about: count.about,
    added: added.map(brief), next: count.words.slice(0, Math.max(perDay - added.length, 0)).map(brief),
    undo: added.some((w) => words.canUndo(goal.id, goal.part, w.word)),
  }
}
// Once a day behind what's shown, so words learned elsewhere leave it. From what's been read: no page is read again.
let counted = null
function recount({ id, part }) {
  const now = `${today()} ${id} ${part}`
  if (counted === now) return
  counted = now
  words.fresh(id, part, { linesFor: async () => mangawords.lines(id, part) || [] }).catch(() => {})
}

export function set(id, part, title) {
  if (!words.last(id, part)) return { error: 'Count its words first.' }
  save({ goal: { id: Number(id), part: partOf(part), title: String(title || ''), day: '', added: [] } })
}
export const stop = () => save({ goal: null })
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
  const list = (goal && words.last(goal.id, goal.part)?.words) || []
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
