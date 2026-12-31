// Claude's look at a manga's words before they're added, through Anki Card Miner: a dictionary doesn't know the manga, so 火影
// came up as firelight and イルカ, a teacher's name, as a dolphin. Asked once for each word, a few days' words at a time and
// ahead of when they're needed, and kept. Without Claude the dictionary's stand.
import { loadFile, saveFile } from './store.js'
import * as miner from './miner.js'

const kept = loadFile('words-checked.json', {}) // manga -> word -> {} (right), or { reading, meaning, skip }
const of = (id, word) => kept[Number(id)]?.[word]
export const checked = (id, word) => Boolean(of(id, word))
export const own = (id, word) => { const { reading, meaning } = of(id, word) || {}; return meaning ? { reading, meaning } : {} }
export const right = (id, words) => words.map((w) => ({ ...w, ...own(id, w.word) }))
// The ones worth a place in a day's words: no names, and no katakana that's just the English word. Those stay in the whole
// list, to add by hand.
export const daily = (id, words) => right(id, words).filter((w) => !of(id, w.word)?.skip)

let running = null
let notBefore = 0 // after a failure
let off = false // Claude isn't there, or is switched off in Anki Card Miner
export const isRunning = () => Boolean(running)
export const isOff = () => off
export function look(id, title, words) {
  if (running || !words.length || Date.now() < notBefore) return running || Promise.resolve()
  running = miner.words('/words-check', { title, words: words.map(({ word, reading, meaning }) => ({ word, reading, meaning })) }, 180000)
    .then((reply) => {
      off = Boolean(reply.off || reply.old)
      if (!reply.words) { notBefore = Date.now() + 600000; return }
      kept[Number(id)] = { ...kept[Number(id)], ...reply.words }
      saveFile('words-checked.json', kept)
      if (words.some((w) => !reply.words[w.word])) notBefore = Date.now() + 600000
    }).catch(() => { notBefore = Date.now() + 600000 }).finally(() => { running = null })
  return running
}
