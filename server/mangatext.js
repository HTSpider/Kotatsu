// What Anki Card Miner read in a manga chapter (mangawords.js), kept beside its count (words.js) in the same folder:
// { of, pages }, with a list of { box, text } for each page read so far, or null for one that couldn't be read. An anime
// episode has none, and that's how the two are told apart. One counted from a word list (wordlists.js) has { list } instead.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

// A volume is counted like a chapter, and goes by 'v3' where a chapter or an episode has its number.
export const isVolume = (part) => /^v\d+(\.\d+)?$/.test(part)
export const partOf = (part) => (isVolume(part) ? String(part) : Number(part))

const fileOf = (id, chapter) => path.join(app.getPath('userData'), 'words', `${Number(id)}-${partOf(chapter)}.text.json`)
export function textOf(id, chapter) {
  try {
    const text = JSON.parse(fs.readFileSync(fileOf(id, chapter), 'utf8'))
    if (Array.isArray(text.list)) return { list: text.list, of: 1, pages: [[]] }
    if (isVolume(chapter)) return together(id, text.chapters)
    return Array.isArray(text.pages) ? text : null
  } catch {
    return null
  }
}
export function keepText(id, chapter, text) {
  const file = fileOf(id, chapter)
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(text))
    fs.renameSync(file + '.tmp', file)
  } catch { /* read again next time */ }
}
// A volume's file only says which chapters it has: { chapters }. Its text is theirs, one after another.
function together(id, chapters) {
  const texts = chapters.map((chapter) => textOf(id, chapter) || { of: 1, pages: [] }) // 1: not read yet, so the volume isn't complete
  return { of: texts.reduce((sum, t) => sum + t.of, 0), pages: texts.flatMap((t) => t.pages), chapters }
}
// How common each word is in Japanese, from every word list kept for this manga, or null when there is none: words read from
// a chapter's pages don't come with it.
export function ranksOf(id) {
  const ranks = new Map()
  try {
    for (const name of fs.readdirSync(path.join(app.getPath('userData'), 'words'))) {
      const [, show, volume] = /^(\d+)-(v[\d.]+)\.text\.json$/.exec(name) || []
      if (Number(show) === Number(id)) for (const w of textOf(id, volume)?.list || []) if (w.rank) ranks.set(w.text, w.rank)
    }
  } catch { /* none */ }
  return ranks.size ? ranks : null
}
export const bubblesOf = (text) => text.pages.flatMap((page) => page || [])
export const missedIn = (text) => text.pages.filter((page) => !page).length
// A chapter's count is about right, not exact: some speech is misread. missed: pages it had to leave out. from: whose list
// it was counted from instead.
export function about(id, chapter) {
  const text = textOf(id, chapter)
  if (!text) return {}
  if (text.list) return { from: 'Jiten' }
  const missed = missedIn(text)
  return { about: true, ...(missed ? { missed } : {}) }
}
// For a word's card: where it's from, and the bubble as it's written rather than as it was counted.
export function forCard(id, chapter, found) {
  const text = textOf(id, chapter)
  if (!text) return {}
  if (text.list) return { source: 'manga' }
  const said = bubblesOf(text)[found.start]?.text
  return { source: 'manga', ...(found.surface && said?.includes(found.surface) ? { text: said } : {}) }
}
