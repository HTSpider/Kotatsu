// Claude's look at a manga's words before they're added, through Anki Card Miner: a dictionary doesn't know the manga, so 火影
// came up as firelight and イルカ, a teacher's name, as a dolphin. Asked once for each word, a few days' words at a time and
// ahead of when they're needed, and kept. Without Claude the dictionary's stand.
// A page is read by a program, which misreads letters and cuts words in the wrong place: 薬 for 輩, 木 out of 木の葉, される out of
// 知らされる. So Claude also gets the speech bubble's picture, and a word is only offered once it has been seen there.
import { loadFile, saveFile, writtenAt } from './store.js'
import * as miner from './miner.js'

const FILE = 'words-checked.json'
let kept = loadFile(FILE, {}) // manga -> word -> { special }, with { reading, meaning } when the dictionary's are wrong, skip, and seen: a bubble as it was read -> { text, surface } as printed, or false when the word isn't there
// A word can be put right in the file while Kotatsu is open: it's read again once it has changed, looked at twice a second at most.
let readAt = writtenAt(FILE)
let lookedAt = 0
let changes = 0
function fresh(now = false) {
  if (!now && Date.now() - lookedAt < 500) return
  lookedAt = Date.now()
  const at = writtenAt(FILE)
  if (!at || at === readAt) return
  const again = loadFile(FILE, null)
  if (!again) return // half written: next time
  readAt = at
  kept = again
  changes++
}
// Goes up each time that happened, for the goal on screen (renderer/goal.js).
export const changed = () => { fresh(); return changes }
const of = (id, word) => { fresh(); return kept[Number(id)]?.[word] }
// What Claude saw in the bubble this word was found in: { text, surface } as they're printed, false when it isn't a word there,
// or undefined when it hasn't looked.
const seen = (id, w) => of(id, w.word)?.seen?.[w.text || '']
export const checked = (id, w) => seen(id, w) !== undefined
export const sure = (id, w) => Boolean(seen(id, w))
export const printed = (id, w) => { const { text, surface } = seen(id, w) || {}; return text && surface ? { text, surface } : {} }
export const own = (id, word) => { const { reading, meaning } = of(id, word) || {}; return meaning ? { reading, meaning } : {} }
export const right = (id, words) => words.map((w) => ({ ...w, ...own(id, w.word) }))
// Only in this manga: its own terms (火影) and its names. The rest are everyday words.
const isOwn = (id, word) => Boolean(of(id, word)?.special) || of(id, word)?.skip === 'name'
export const grouped = (id, words) => right(id, words).filter((w) => seen(id, w) !== false).map((w) => ({ ...w, ...(isOwn(id, w.word) ? { own: true } : {}), ...(of(id, w.word)?.skip ? { skip: true } : {}) }))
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
let off = false // Claude isn't there, is switched off in Anki Card Miner, or that one is too old to look at bubbles
export const isRunning = () => Boolean(running)
export const isOff = () => off
const AT_ONCE = 12 // pictures in one question: about 20 seconds
// bubbleOf: what a word was found in, { text, surface, picture }, or null for one from a word list nobody has to doubt.
// Without it only the words themselves are looked at.
export function look(id, title, words, bubbleOf = null) {
  if (running || !words.length || Date.now() < notBefore) return running || Promise.resolve()
  const failed = () => { notBefore = Date.now() + 600000 }
  const some = async (list) => {
    const sent = []
    for (const w of list) {
      const bubble = await bubbleOf?.(w).catch(() => undefined)
      if (bubbleOf && (bubble === undefined || (bubble && !bubble.picture))) { failed(); continue } // its page can't be had now: not offered, and tried again later
      sent.push({ w, bubble, word: { word: w.word, reading: w.reading, meaning: w.meaning, ...bubble } })
    }
    if (!sent.length) return
    const reply = await miner.words('/words-check', { title, words: sent.map(({ word }) => word) }, 180000)
    const old = reply.words && sent.some(({ bubble, word }) => bubble && reply.words[word.word] && reply.words[word.word].there === undefined)
    off = Boolean(reply.off || reply.old || old)
    if (reply.words) for (const { word } of sent) askedFor.add(`${id} ${word.word}`)
    if (off) failed() // asked again in a while
    if (!reply.words) return failed()
    fresh(true)
    const all = { ...kept[Number(id)] }
    for (const { w, bubble } of sent) {
      const said = reply.words[w.word]
      if (!said) { failed(); continue }
      const { there, printed: text, found: surface, ...about } = said
      const before = all[w.word]
      const saw = !bubbleOf || old ? null : { ...before?.seen, [w.text || '']: !bubble ? {} : there ? { text, surface } : false }
      // What's said of a word that isn't there is about another one.
      // A meaning that was put right once stays, whichever line the word is met in next.
      all[w.word] = { ...(bubble && there === false ? { special: false, ...before } : { ...about, ...(before?.meaning ? { reading: before.reading, meaning: before.meaning } : {}) }), ...(saw || before?.seen ? { seen: saw || before.seen } : {}) }
    }
    kept[Number(id)] = all
    saveFile(FILE, kept)
    readAt = writtenAt(FILE)
  }
  const size = bubbleOf ? AT_ONCE : 60
  running = Promise.all(Array.from({ length: Math.ceil(words.length / size) }, (_, n) => some(words.slice(n * size, (n + 1) * size))))
    .then(() => {}, failed).finally(() => { running = null })
  return running
}
