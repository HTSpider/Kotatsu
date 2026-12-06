// Movies you've seen: the films on your Letterboxd (kept on disk, so pages never wait for it), movies you finished in
// Kotatsu, and ones you mark by hand on a poster. Marks by hand win, and go to your other device through the cloud
// mailbox, like the films.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { app } from 'electron'
import { settings, saveSettings, progress } from './store.js'
import { note } from './log.js'

const phoneApp = process.env.KOTATSU_PHONE_APP === '1'
const FILE = path.join(app.getPath('userData'), 'seen.json')
const EVERY = 6 * 3600000
let data = { user: '', fetched: 0, films: [], marks: {} }
try { data = { ...data, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) } } catch { /* nothing yet */ }
let films = new Set(data.films)
const save = () => fs.writeFile(FILE, JSON.stringify(data), () => {})

// "Spirited Away" and "Spirited Away (2001)" alike; accents, punctuation and "&" don't matter.
// Letters and digits of any script are kept, punctuation dropped. (Not with \p{L}: the phone's Node has no Unicode
// tables, and one \p{...} in the code stops the phone app from starting at all.)
const NOT_LETTER = /[^a-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u1fff\u2c00-\u2dff\u3040-\ud7ff\uf900-\ufaff\uff10-\uff19\uff21-\uff3a\uff41-\uff5a\uff66-\uffdc]+/g
const words = (name) => String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(NOT_LETTER, '')
  // The same film under another name on Letterboxd and IMDb (UK / US titles and the like).
  .replace(/^se7en$/, 'seven').replace('philosophersstone', 'sorcerersstone').replace('fantastic4', 'fantasticfour')
const yearOf = (y) => Number(String(y || '').match(/\d{4}/)?.[0]) || 0

// Your Letterboxd rating for a catalogue movie (0 when you haven't rated it), for Recommended.
let ratings = null
let ratingsAt = -1
export function ratingOf(item) {
  if (ratingsAt !== (data.taste?.at || 0)) { ratings = new Map((data.taste?.rated || []).map((f) => [`${words(f.t)}|${f.y}`, f.r])); ratingsAt = data.taste?.at || 0 }
  const w = words(item.name)
  const y = yearOf(item.year)
  for (const n of [y, y - 1, y + 1]) if (ratings.has(`${w}|${n}`)) return ratings.get(`${w}|${n}`)
  return 0
}

// Movies, shows, anime and manga can be marked by hand (anime and manga by their AniList id: al123 / mg123); only
// movies are also seen from Letterboxd or from finishing them in Kotatsu.
const ID = /^(tt|al|mg)\d+$/
export const markId = (item) => (item?.type === 'anime' ? `al${item.id}` : item?.type === 'manga' ? `mg${item.id}` : String(item?.id || ''))
export function isSeen(item) {
  if (!item?.id) return false
  const mark = data.marks[markId(item)]
  if (mark) return mark.seen
  if (item.type && item.type !== 'movie') return false
  if (progress[item.id]?.finished) return true
  const w = words(item.name)
  const y = yearOf(item.year)
  if (w && [y, y - 1, y + 1].some((n) => films.has(`${w}|${n}`))) return true // Letterboxd and IMDb sometimes differ by a year
  // "Star Wars: Episode IV - A New Hope" is "Star Wars" on Letterboxd: the part before the colon, same year.
  const head = words(String(item.name).split(/:| - /)[0])
  if (head !== w && head.length > 3 && films.has(`${head}|${y}`)) return true
  // "Mission: Impossible - Dead Reckoning Part One" is "...Dead Reckoning" on Letterboxd: one name starts with the
  // other, same year (give or take one), and the shorter is long enough not to be a common word ("Scream").
  if (w.length < 8) return false
  for (const n of [y, y - 1, y + 1]) {
    for (const f of byYear().get(n) || []) {
      const [short, long] = f.length < w.length ? [f, w] : [w, f]
      if (short.length >= 8 && short.length >= long.length * 0.6 && long.startsWith(short)) return true
    }
  }
  return false
}
// Your films' names by year (made again when the films change).
let years = null
let yearsSize = -1
function byYear() {
  if (yearsSize !== films.size) {
    years = new Map()
    for (const k of films) { const [f, y] = k.split('|'); const n = Number(y); if (!years.has(n)) years.set(n, []); years.get(n).push(f) }
    yearsSize = films.size
  }
  return years
}

// Movies and shows get a seen flag; ones you haven't seen come first (otherwise in the same order).
// Marks seen movies and shows, and moves them to the end. keepOrder (searches): marked only, so the title you typed
// stays first even when you've seen it.
export function decorate(list, { keepOrder = false } = {}) {
  if (!Array.isArray(list)) return list
  const out = list.map((m) => (m?.type === 'movie' || m?.type === 'series' ? { ...m, seen: isSeen(m) } : m))
  if (keepOrder) return out
  return [...out.filter((m) => !m?.seen), ...out.filter((m) => m?.seen)]
}

export function mark(id, seen) {
  if (!ID.test(String(id))) throw new Error('Unknown title')
  data.marks[id] = { seen: Boolean(seen), at: Date.now() }
  save()
}

// For the cloud mailbox: marks changed since a time, and taking the other device's (newest wins).
export const marksSince = (t) => Object.fromEntries(Object.entries(data.marks).filter(([, m]) => m.at > t))
export function takeMarks(marks) {
  let changed = false
  for (const [id, m] of Object.entries(marks || {})) {
    if (ID.test(id) && typeof m?.at === 'number' && m.at > (data.marks[id]?.at || 0)) { data.marks[id] = { seen: Boolean(m.seen), at: m.at }; changed = true }
  }
  if (changed) save()
  return changed
}

// ----- Letterboxd -----
// All your films come from Letterboxd's own data export (Settings › Data › Export your data), read once: picked up from
// Downloads by itself on the PC, or added from Settings. After that, new ones come from your newest films page and your
// RSS feed (two requests every few hours). Films are only ever added, so a page that doesn't load loses nothing.
const user = () => String(settings.letterboxd || '').trim()
const unescape = (s) => s.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
const key = (title, year) => `${words(title)}|${year || ''}`

function add(keys, how) {
  const before = films.size
  for (const k of keys) if (!k.startsWith('|')) films.add(k)
  if (films.size === before) return 0
  data.films = [...films]
  save()
  note(`seen: ${films.size - before} more films (${how})`)
  return films.size - before
}

// The newest films page: "Title (2024)" on each poster. The RSS feed: your diary.
const filmsOnPage = (html) => [...html.matchAll(/data-item-name="([^"]+)"/g)].map((m) => {
  const [, title, year] = unescape(m[1]).match(/^(.*) \((\d{4})\)$/) || [null, unescape(m[1]), '']
  return key(title, year)
})
// Each diary entry in the feed: title, year, when you watched it and your rating (for Recommended).
const tasteInFeed = (xml) => [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
  const tag = (n) => item.match(new RegExp(`<letterboxd:${n}>([^<]*)</letterboxd:${n}>`))?.[1] || ''
  return { t: unescape(tag('filmTitle')), y: tag('filmYear'), d: tag('watchedDate'), r: Number(tag('memberRating')) || 0 }
}).filter((f) => f.t && f.y)
const filmsInFeed = (xml) => [...xml.matchAll(/<letterboxd:filmTitle>([^<]*)<\/letterboxd:filmTitle>\s*<letterboxd:filmYear>(\d{4})/g)].map((m) => key(unescape(m[1]), m[2]))

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (r.status === 404) throw new Error('No Letterboxd account with that name.')
  return r.ok ? r.text() : '' // busy or asking for a check: try again next time
}

let running = null
export function refresh({ force = false } = {}) {
  findExport()
  const name = user()
  if (!name || running || (!force && data.user === name && Date.now() - data.fetched < EVERY)) return running || Promise.resolve(status())
  running = (async () => {
    try {
      const [page, feed] = await Promise.all([get(`https://letterboxd.com/${encodeURIComponent(name)}/films/`), get(`https://letterboxd.com/${encodeURIComponent(name)}/rss/`)])
      add([...filmsOnPage(page), ...filmsInFeed(feed)], 'Letterboxd')
      addTaste({ recent: tasteInFeed(feed) })
      data.user = name
      data.fetched = Date.now()
      data.problem = ''
    } catch (error) {
      data.problem = /fetch failed|abort|timeout/i.test(error.message) ? '' : error.message
    } finally {
      save()
      running = null
    }
    return status()
  })()
  return running
}

// ----- The export: a .zip with watched.csv in it (or just watched.csv) -----
function unzip(buf, want) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) return null
  let at = buf.readUInt32LE(end + 16)
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLength = buf.readUInt16LE(at + 28)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength)
    const local = buf.readUInt32LE(at + 42)
    if (name === want) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const body = buf.subarray(start, start + size)
      // zlib only when a zip is read: the phone copy is only proven to start this way (tested on the phone's Node 18).
      return method === 8 ? createRequire(import.meta.url)('node:zlib').inflateRawSync(body) : body
    }
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
  }
  return null
}
function csvRows(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

// ----- Your taste, for Recommended: favourites (profile.csv), ratings, likes and what you watched lately -----
export const taste = () => data.taste || { favourites: [], rated: [], liked: [], recent: [] }
function table(buf, file) {
  const text = unzip(buf, file)
  if (!text) return []
  const [head, ...rows] = csvRows(text.toString('utf8').replace(/^\uFEFF/, ''))
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])))
}
function tasteInExport(buf, head, rows) {
  const at = (n) => head.indexOf(n)
  const watched = rows.filter((r) => r[at('Name')]).map((r) => ({ t: r[at('Name')], y: r[at('Year')], d: r[at('Date')], uri: r[at('Letterboxd URI')] }))
  const byUri = new Map(watched.map((f) => [f.uri, f]))
  const film = (r) => ({ t: r.Name, y: r.Year, d: r.Date })
  // Only the Favorite Films column is read from profile.csv (links to films, matched through watched.csv).
  const favourites = (table(buf, 'profile.csv')[0]?.['Favorite Films'] || '').split(/[\s,]+/).map((u) => byUri.get(u)).filter(Boolean)
  return {
    favourites: favourites.map(({ t, y }) => ({ t, y })),
    rated: table(buf, 'ratings.csv').filter((r) => r.Name).map((r) => ({ ...film(r), r: Number(r.Rating) || 0 })),
    liked: table(buf, 'likes/films.csv').filter((r) => r.Name).map(film),
    recent: [...watched].sort((a, b) => b.d.localeCompare(a.d)).slice(0, 40).map(({ t, y, d }) => ({ t, y, d })),
    replace: true,
  }
}
function addTaste(t) {
  const now = taste()
  const merge = (a, b, n) => [...new Map([...b, ...a].map((f) => [key(f.t, f.y), f])).values()].sort((x, y) => String(y.d || '').localeCompare(String(x.d || ''))).slice(0, n)
  data.taste = {
    favourites: t.favourites?.length ? t.favourites : now.favourites,
    rated: t.replace ? t.rated : merge(now.rated, (t.recent || []).filter((f) => f.r), 2000),
    liked: t.replace ? t.liked : now.liked,
    recent: merge(now.recent, t.recent || [], 40),
    at: Date.now(),
  }
  save()
}

export function importExport(buf) {
  const csv = buf.readUInt32LE(0) === 0x04034b50 ? unzip(buf, 'watched.csv') : buf
  if (!csv) throw new Error("That isn't a Letterboxd export (no watched.csv in it).")
  const [head, ...rows] = csvRows(csv.toString('utf8').replace(/^﻿/, ''))
  const name = head?.indexOf('Name') ?? -1
  const year = head?.indexOf('Year') ?? -1
  if (name < 0) throw new Error("That isn't a Letterboxd export (no watched.csv in it).")
  const keys = rows.filter((r) => r[name]).map((r) => key(r[name], r[year]))
  add(keys, 'export')
  if (csv !== buf) addTaste(tasteInExport(buf, head, rows))
  data.exported = Date.now()
  save()
  return { ...status(), added: keys.length }
}

// The PC looks in Downloads for a new export (letterboxd-yourname-….zip) every couple of minutes.
function findExport() {
  if (phoneApp) return
  try {
    const folder = app.getPath('downloads')
    const newest = fs.readdirSync(folder).filter((n) => /^letterboxd-.*\.zip$/i.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(folder, n)).mtimeMs })).sort((a, b) => b.t - a.t)[0]
    if (!newest || newest.t <= (data.exportFile || 0)) return
    data.exportFile = newest.t
    importExport(fs.readFileSync(path.join(folder, newest.n)))
    // The export is named after your account (letterboxd-name-2026-11-12-…): that's your Letterboxd name, if it isn't set yet.
    const name = newest.n.match(/^letterboxd-(.+?)-\d{4}-\d{2}-\d{2}/i)?.[1]
    if (name && !user()) { settings.letterboxd = name; saveSettings(); refresh({ force: true }).catch(() => {}) }
  } catch (error) { note(`seen: export not read (${error.message})`) }
}

// For the cloud mailbox: the films go to the other device when they change (only ever added there too).
export const filmsMark = () => `${films.size}:${data.taste?.at || 0}`
export const allFilms = () => data.films
// Films seen elsewhere (Trakt): [{ title, year }].
export const addTitles = (list, how) => add(list.map((f) => key(f.title, f.year)), how)
export const takeFilms = (list) => (Array.isArray(list) ? add(list.filter((k) => typeof k === 'string' && k.length < 300), 'your other device') : 0)

export const status = () => ({ user: user(), films: films.size, exported: Boolean(data.exported), fetched: data.fetched, problem: data.problem || '' })

setTimeout(() => refresh().catch(() => {}), 6000)
setInterval(() => refresh().catch(() => {}), 2 * 60000) // finds a new export quickly; Letterboxd itself only every few hours
