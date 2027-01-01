// Claude's look at a manga's words before they're added, through Anki Card Miner: a dictionary doesn't know the manga, so 火影
// came up as firelight and イルカ, a teacher's name, as a dolphin. Asked once for each word, a few days' words at a time and
// ahead of when they're needed, and kept. Without Claude the dictionary's stand.
import { loadFile, saveFile } from './store.js'
import * as miner from './miner.js'

const kept = loadFile('words-checked.json', {}) // manga -> word -> { special }, with { reading, meaning } when the dictionary's are wrong, and skip
const of = (id, word) => kept[Number(id)]?.[word]
export const checked = (id, word) => Boolean(of(id, word))
export const own = (id, word) => { const { reading, meaning } = of(id, word) || {}; return meaning ? { reading, meaning } : {} }
export const right = (id, words) => words.map((w) => ({ ...w, ...own(id, w.word) }))
// Only in this manga: its own terms (火影) and its names. The rest are everyday words.
const isOwn = (id, word) => Boolean(of(id, word)?.special) || of(id, word)?.skip === 'name'
export const grouped = (id, words) => right(id, words).map((w) => ({ ...w, ...(isOwn(id, w.word) ? { own: true } : {}), ...(of(id, w.word)?.skip ? { skip: true } : {}) }))
export const ownOf = (id, words) => words.filter((w) => isOwn(id, w.word)).length
// The ones worth a place in a day's words: no names, and no katakana that's just the English word. Those stay in the whole
// list, to add by hand. The manga's own terms come after the everyday words.
export const daily = (id, words) => {
  const worth = grouped(id, words).filter((w) => !w.skip)
  return [...worth.filter((w) => !w.own), ...worth.filter((w) => w.own)]
}
// A manga's own terms are always rare elsewhere, so only the rare words need a look to tell the two apart.
const RARE = 8000
const askedFor = new Set() // since Kotatsu was opened, so an older Anki Card Miner isn't asked again and again
const isSorted = (id, word) => typeof of(id, word)?.special === 'boolean' || askedFor.has(`${id} ${word}`)
export const unsorted = (id, words) => words.filter((w) => w.rank !== undefined && (w.rank || Infinity) > RARE && !isSorted(id, w.word))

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
      if (reply.words) for (const { word } of words) askedFor.add(`${id} ${word}`)
      if (!reply.words) { notBefore = Date.now() + 600000; return }
      kept[Number(id)] = { ...kept[Number(id)], ...reply.words }
      saveFile('words-checked.json', kept)
      if (words.some((w) => !reply.words[w.word])) notBefore = Date.now() + 600000
    }).catch(() => { notBefore = Date.now() + 600000 }).finally(() => { running = null })
  return running
}
