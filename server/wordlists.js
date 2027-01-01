// Word lists for manga from Jiten (jiten.moe), volume by volume. They are used before reading any pages: every word is in
// the dictionary, and nothing has to be downloaded or read first. Only the volume being counted is asked for, once, through
// Jiten's public API (120 requests a minute and 50 lists a day without an account; copying the site isn't allowed). Its
// lists are CC BY-SA 4.0, so a count made from one says so.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { note } from './log.js'

const API = 'https://api.jiten.moe/api/media-deck/'
const MANGA = 9 // its number for a manga
async function get(what) {
  const response = await fetch(API + what, { signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error(`Jiten answered ${response.status}`)
  return response.json()
}

// Which volumes (and chapters, for the few it has that way) of a manga it has: { v1: its number there, ... }. Kept for 30 days.
const fileOf = (id) => path.join(app.getPath('userData'), 'words', `lists-${Number(id)}.json`)
const asking = new Map()
export function parts(id) {
  const key = Number(id)
  try {
    const kept = JSON.parse(fs.readFileSync(fileOf(key), 'utf8'))
    if (Date.now() - kept.at < 30 * 86400000) return Promise.resolve(kept.parts)
  } catch { /* not asked yet */ }
  if (!asking.has(key)) asking.set(key, look(key).finally(() => asking.delete(key)))
  return asking.get(key)
}
async function look(id) {
  const found = {}
  const [deck] = await get(`by-link-id/4/${id}`) // 4: AniList
  for (let from = 0, of = 1; deck && from < Math.min(of, 400);) {
    const { data, totalItems, pageSize } = await get(`${deck}/detail?offset=${from}`)
    if (data?.mainDeck?.mediaType !== MANGA) break
    for (const { deckId, originalTitle } of data.subDecks || []) {
      const [, kind, n] = /^(Volume|Chapter) 0*(\d+(?:\.\d+)?)$/.exec(originalTitle || '') || []
      if (kind) found[`${kind === 'Volume' ? 'v' : ''}${Number(n)}`] = deckId
    }
    of = totalItems
    from += pageSize || 25
  }
  try { fs.writeFileSync(fileOf(id), JSON.stringify({ at: Date.now(), parts: found })) } catch { /* asked again next time */ }
  return found
}

const plain = (text) => String(text).replace(/\[[^\]]*\]/g, '') // 本[ほん]当[とう]
const isName = (w) => w.partsOfSpeech?.length > 0 && w.partsOfSpeech.every((p) => /\bname\b|^family or surname$|^name-|^full name /.test(p))

// The words of one volume in the order they come up, names left out: [{ text, entry, times, rank }] (rank: its place
// among all words in everything Jiten has, 1 the most common. entry: its number in the
// dictionary, which Anki Card Miner has too, so 里 is さと and not り), or null when it doesn't have it.
export async function wordsOf(id, part) {
  const deck = (await parts(id))[part]
  if (!deck) return null
  const words = []
  for (let from = 0, of = 1; from < of; from += 200) {
    const { data, totalItems } = await get(`${deck}/vocabulary?limit=200&sortBy=chrono&offset=${from}`)
    if (!data?.words?.length) break
    of = totalItems
    for (const w of data.words) if (w.mainReading?.text && !isName(w)) words.push({ text: plain(w.mainReading.text), entry: w.wordId, times: w.occurrences || 1, rank: w.mainReading.frequencyRank || null })
  }
  note(`words: a list of ${words.length} from Jiten`)
  return words.length ? words : null
}
