// Japanese subtitles for anime from Jimaku (jimaku.cc), the same place Anki Card Miner looks. Works without a key:
// Jimaku's public pages list every show (with its AniList id) and each show's files. With a Jimaku key (Settings) its
// API is used instead. Used to show which episodes have Japanese subtitles, and to give episodes Japanese lines.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { settings, loadFile, saveFile } from './store.js'
import * as player from './player.js'

const SITE = 'https://jimaku.cc'
const API = `${SITE}/api`
const SUBS = /\.(srt|ass|ssa|vtt)$/i
const folder = path.join(app.getPath('userData'), 'subs-temp')
const HEADERS = { 'User-Agent': 'Kotatsu (personal anime player)' }

async function get(p) {
  const response = await fetch(API + p, { headers: { Authorization: settings.jimakuKey }, signal: AbortSignal.timeout(15000) })
  if (response.status === 401) throw new Error('Jimaku says the key is wrong.')
  if (!response.ok) throw new Error(`Jimaku answered ${response.status}`)
  return response.json()
}
async function page(p) {
  const response = await fetch(SITE + p, { headers: HEADERS, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`Jimaku answered ${response.status}`)
  return response.text()
}
const unescape = (t) => t.replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')

// ----- Without a key: Jimaku's list of every show (kept for a day), and each show's files -----

const index = loadFile('jimaku-index.json', { at: 0, shows: {} }) // anilist id -> [entry ids]
let indexLoading = null
function showsIndex() {
  if (Date.now() - index.at < 86400000 && Object.keys(index.shows).length) return Promise.resolve(index.shows)
  if (!indexLoading) {
    indexLoading = page('/').then((html) => {
      const shows = {}
      for (const [, extra, id] of html.matchAll(/data-extra="([^"]*)">\s*<a href="\/entry\/(\d+)"/g)) {
        try {
          const anilist = JSON.parse(unescape(extra)).anilist_id
          if (anilist) (shows[anilist] ||= []).push(Number(id))
        } catch { /* one odd entry */ }
      }
      if (Object.keys(shows).length > 100) {
        index.at = Date.now()
        index.shows = shows
        try { saveFile('jimaku-index.json', index) } catch { /* next time */ }
      }
      return index.shows
    }).finally(() => { indexLoading = null })
  }
  return Object.keys(index.shows).length ? Promise.resolve(index.shows) : indexLoading
}
async function siteFiles(entryId) {
  const html = await page(`/entry/${entryId}`)
  const seen = new Map()
  for (const [, href] of html.matchAll(/href="(\/entry\/\d+\/download\/[^"]+)"/g)) {
    const url = SITE + unescape(href)
    const name = decodeURIComponent(url.split('/download/')[1] || '')
    if (SUBS.test(name) && !seen.has(name)) seen.set(name, { name, url })
  }
  return [...seen.values()]
}

// Every subtitle file for a show, from up to three Jimaku entries (some shows have a few). Kept for six hours.
const filesCache = new Map()
function filesOf(anilistId) {
  const hit = filesCache.get(anilistId)
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.files
  const files = (async () => {
    const out = []
    if (settings.jimakuKey) {
      const entries = await get(`/entries/search?anilist_id=${Number(anilistId)}&anime=true`)
      for (const entry of entries.slice(0, 3)) out.push(...(await get(`/entries/${entry.id}/files`).catch(() => { out.missed = true; return [] })).filter((f) => SUBS.test(f.name)).map((f) => ({ name: f.name, url: f.url })))
    } else {
      const ids = (await showsIndex())[anilistId] || []
      for (const id of ids.slice(0, 3)) out.push(...(await siteFiles(id).catch(() => { out.missed = true; return [] })))
    }
    if (out.missed) filesCache.delete(anilistId) // not the whole list: looked for again next time
    return out
  })()
  files.catch(() => filesCache.delete(anilistId))
  filesCache.set(anilistId, { at: Date.now(), files })
  return files
}

// Episode number from a file name like "[Group] Show - 05 [1080p].srt", "Show - E005 [TV].srt" or "Show.S01E05.ja.srt".
function episodeOf(name) {
  const base = name.replace(SUBS, '').replace(/\b(1080|720|480|2160)p?\b|x26[45]|10.?bits?|\b(19|20)\d\d\b/gi, ' ')
  const m = /S\d{1,2}\s?E(\d{1,4})/i.exec(base) || /(?:\bE|ep(?:isode)?|第)\s*0*(\d{1,4})/i.exec(base) || /[\s_\-\[(.]0*(\d{1,4})(?:v\d)?(?=[\s_\])\-.]|$)/.exec(base)
  return m ? Number(m[1]) : null
}

// Which episodes have Japanese subtitles: { available: true, episodes: [1, 2, …] } (or a reason it couldn't tell).
export async function episodesWithSubs(anilistId) {
  const found = new Set()
  for (const f of await filesOf(anilistId)) { const n = episodeOf(f.name); if (n) found.add(n) }
  return { available: found.size > 0, episodes: [...found].sort((a, b) => a - b) }
}

// The Japanese lines for one episode (an SRT if there is one; it has the fewest signs and effects mixed in).
const cueCache = new Map()
const failed = new Set() // episodes Jimaku didn't answer about, as opposed to having nothing for them
export const didntAnswer = (anilistId, episode) => failed.has(`${anilistId}:${episode}`)
export function cuesFor(anilistId, episode) {
  if (!anilistId || !episode) return Promise.resolve([])
  const key = `${anilistId}:${episode}`
  if (!cueCache.has(key)) {
    cueCache.set(key, (async () => {
      const all = await filesOf(anilistId)
      let missed = all.missed
      const files = all.filter((f) => episodeOf(f.name) === Number(episode))
      files.sort((a, b) => Number(!/\.srt$/i.test(a.name)) - Number(!/\.srt$/i.test(b.name)))
      for (const f of files.slice(0, 3)) {
        const response = await fetch(f.url, { headers: HEADERS, signal: AbortSignal.timeout(20000) }).catch(() => null)
        if (!response?.ok) { if (response?.status !== 404) missed = true; continue }
        fs.mkdirSync(folder, { recursive: true })
        const file = path.join(folder, `jimaku-${anilistId}-${episode}${path.extname(f.name).toLowerCase()}`)
        fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
        const cues = await player.readSubtitleFile(file)
        if (cues.length > 20) { failed.delete(key); return cues }
      }
      if (missed) throw new Error("Jimaku didn't answer")
      failed.delete(key)
      return []
    })().catch(() => { failed.add(key); cueCache.delete(key); return [] }))
  }
  return cueCache.get(key)
}
