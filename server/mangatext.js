// What Anki Card Miner read in a manga chapter (mangawords.js), kept beside its count (words.js) in the same folder:
// { of, pages }, with a list of { box, text } for each page read so far, or null for one that couldn't be read. An anime
// episode has none, and that's how the two are told apart.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

const fileOf = (id, chapter) => path.join(app.getPath('userData'), 'words', `${Number(id)}-${Number(chapter)}.text.json`)
export function textOf(id, chapter) {
  try {
    const text = JSON.parse(fs.readFileSync(fileOf(id, chapter), 'utf8'))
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
export const bubblesOf = (text) => text.pages.flatMap((page) => page || [])
export const missedIn = (text) => text.pages.filter((page) => !page).length
// A chapter's count is about right, not exact: some speech is misread. missed: pages it had to leave out.
export function about(id, chapter) {
  const text = textOf(id, chapter)
  if (!text) return {}
  const missed = missedIn(text)
  return { about: true, ...(missed ? { missed } : {}) }
}
// For a word's card: where it's from, and the bubble as it's written rather than as it was counted.
export function forCard(id, chapter, found) {
  const text = textOf(id, chapter)
  if (!text) return {}
  const said = bubblesOf(text)[found.start]?.text
  return { source: 'manga', ...(found.surface && said?.includes(found.surface) ? { text: said } : {}) }
}
