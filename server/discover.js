// More to find on Film & TV, Anime and Manga, each tab from its own history only:
//  - "Because you watched X" (or read, for manga): a row for each of the 3 titles you finished most recently on that tab
//    (Kotatsu's own history, plus Letterboxd for films and your AniList list for anime and manga). When you finish
//    something new the rows follow, since the newest title becomes a row of its own.
//  - Genre rows for the genres you like most on that tab, and the genre chips (pages link to the search with that genre).
//  - Film & TV also gets "New this year" (popular, well-rated, from TMDB).
// Worked out in the background and kept on disk, so pages show the last rows at once and never wait for TMDB or AniList.
import { progress, loadFile, saveFile, settings } from './store.js'
import * as anilist from './anilist.js'
import * as media from './media.js'
import * as seen from './seen.js'
import * as recs from './recs.js'
import * as animeids from './animeids.js'
import { note } from './log.js'

const TABS = ['film', 'anime', 'manga']
const EVERY = 12 * 3600000
const VERSION = 5 // 4: rows of 50; 5: only from what you finished
const saved = loadFile('discover.json', {}) // tab -> { at, key, v, because: [{ name, id, list }], genres: [{ genre, list }], extra: [...] }
const store = () => { try { saveFile('discover.json', saved) } catch { /* next time */ } }
const ROW = 50 // titles per row (rows slide sideways, so there's room for plenty)

// ----- What each tab is based on -----
const time = (d) => (typeof d === 'number' ? d : Date.parse(d) || 0)
const distinct = (list, key) => { const had = new Set(); return list.filter((x) => { const k = key(x); return k && !had.has(k) && had.add(k) }) }

// Only what you got to the end of: the whole film, or the last episode or chapter that's out (`next` is null then). One you
// left halfway says nothing about what you like.
const ended = (p) => Boolean(p.finished) && (p.type === 'movie' || p.next === null)

// Films and shows: watched in Kotatsu or logged on Letterboxd, newest first.
function filmSeeds() {
  const own = Object.values(progress).filter((p) => (p.type === 'movie' || p.type === 'series') && /^tt\d+$/.test(p.id) && ended(p))
    .map((p) => ({ name: p.name, imdb: p.id, at: time(p.updated) }))
  const letterboxd = seen.taste().recent.map((f) => ({ name: f.t, t: f.t, y: f.y, at: time(f.d) }))
  return distinct([...own, ...letterboxd].sort((a, b) => b.at - a.at), (s) => String(s.name || '').toLowerCase()).slice(0, 3)
}

// Anime or manga: Kotatsu's own history, then your AniList list (finished, rewatching), newest first.
async function aniSeeds(type) {
  const kind = type === 'ANIME' ? 'anime' : 'manga'
  const own = Object.values(progress).filter((p) => p.type === kind && p.anilistId && ended(p))
    .map((p) => ({ name: p.name, id: Number(p.anilistId), at: time(p.updated) }))
  const list = settings.anilist?.token ? ((type === 'ANIME' ? await anilist.myList() : await anilist.myMangaList()) || []) : []
  const fromList = list.filter((m) => ['COMPLETED', 'REPEATING'].includes(m.list?.status))
    .map((m) => ({ name: m.name, english: m.english, id: m.id, at: (m.list.updated || 0) * 1000 }))
  return { seeds: distinct([...own, ...fromList].sort((a, b) => b.at - a.at), (s) => s.id).slice(0, 3), list }
}

// A quick fingerprint of what the rows are based on, so watching something new works them out again.
const quickKey = (tab) => {
  if (tab === 'film') return filmSeeds().map((s) => s.name).join('|')
  const kind = tab === 'anime' ? 'anime' : 'manga'
  return Object.values(progress).filter((p) => p.type === kind && p.anilistId && ended(p)).sort((a, b) => time(b.updated) - time(a.updated)).slice(0, 3).map((p) => p.anilistId).join('|')
}

// ----- Working the rows out -----
async function film() {
  const seeds = filmSeeds()
  const because = []
  for (const s of seeds) {
    const list = await recs.becauseOf(s, ROW).catch((error) => { note(`discover, because ${s.name}: ${error.message}`); return [] })
    if (list.length >= 4) because.push({ name: s.name, list })
  }
  // Genre rows: the genres your picks lean to most (what's popular in each right now, unseen ones only).
  const liked = recs.tasteGenres().filter((g) => g !== 'Animation')
  const genres = []
  const used = new Set(because.flatMap((b) => b.list.map((m) => m.id)))
  for (const genre of (liked.length ? liked : ['Action', 'Comedy', 'Thriller', 'Drama']).slice(0, 6)) {
    const [movies, shows] = await Promise.all(['movie', 'series'].map(async (type) => (await recs.popularInGenre(type, genre).catch(() => null)) || media.catalog(type, { genre }).catch(() => [])))
    const anime = await animeids.anilistFor([...movies, ...shows].map((m) => m.id)).catch(() => ({}))
    const fresh = (m) => !anime[m.id] && !progress[m.id] && !seen.isSeen(m) && !used.has(m.id)
    const m = movies.filter(fresh)
    const sh = shows.filter(fresh)
    // Two movies to one show, so both kinds are there.
    const list = []
    while (list.length < ROW && (m.length || sh.length)) { if (m.length) list.push(m.shift()); if (m.length && list.length < ROW) list.push(m.shift()); if (sh.length && list.length < ROW) list.push(sh.shift()) }
    list.forEach((x) => used.add(x.id))
    if (list.length >= 4) genres.push({ genre, list })
  }
  // New this year: this year's popular, well-rated movies and shows you haven't seen (TMDB).
  const year = String(new Date().getFullYear())
  const fresh = await recs.newThisYear(ROW).catch((error) => { note(`discover, new this year: ${error.message}`); return [] })
  return { because, genres, extra: fresh.length >= 4 ? [{ title: 'New this year', list: fresh, more: `#/movies?year=${year}&sort=rating` }] : [] }
}

async function ani(type) {
  const { seeds, list } = await aniSeeds(type)
  const mine = new Set(list.map((m) => m.id))
  const because = []
  for (const s of seeds) {
    const found = await anilist.recommendationsFor(s.id, type).catch((error) => { note(`discover, because ${s.name}: ${error.message}`); return [] })
    const rows = found.filter((m) => !mine.has(m.id) && m.id !== s.id).slice(0, ROW)
    if (rows.length >= 3) because.push({ name: s.name, english: s.english, id: s.id, list: rows })
  }
  // The genres of what you've watched or read, weighted by your score (finished and liked count most).
  const weight = new Map()
  for (const m of list) {
    if (!['CURRENT', 'COMPLETED', 'REPEATING'].includes(m.list?.status)) continue
    const w = m.list.score ? m.list.score / 10 : 0.6
    for (const g of m.genres || []) weight.set(g, (weight.get(g) || 0) + w)
  }
  const liked = [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g).filter((g) => g !== 'Hentai') // (adult titles are never shown)
  // Popular this week (AniList's trending), then most popular and best rated to fill up. A title is only in
  // the first row it fits, so the rows don't repeat each other.
  const used = new Set(because.flatMap((b) => b.list.map((m) => m.id)))
  const genres = []
  const browse = type === 'ANIME' ? anilist.browse : anilist.browseManga
  for (const genre of (liked.length ? liked : ['Action', 'Romance', 'Comedy', 'Fantasy']).slice(0, 6)) {
    const lists = await Promise.all(['TRENDING_DESC', 'POPULARITY_DESC', 'SCORE_DESC'].map((sort) => browse({ genre, sort }).catch(() => [])))
    const rows = distinct(lists.flat(), (m) => m.id).filter((m) => !mine.has(m.id) && !used.has(m.id)).slice(0, ROW)
    rows.forEach((m) => used.add(m.id))
    if (rows.length >= 4) genres.push({ genre, list: rows })
  }
  return { because, genres, extra: [] }
}

const running = {}
function work(tab) {
  if (running[tab]) return running[tab]
  const key = quickKey(tab)
  // Background work: its AniList questions wait behind the page you're on (anilist.js, Pacing).
  running[tab] = anilist.inBackground(async () => {
    try {
      const r = tab === 'film' ? await film() : await ani(tab === 'anime' ? 'ANIME' : 'MANGA')
      saved[tab] = { at: Date.now(), key, v: VERSION, ...r }
      store()
    } catch (error) { note(`discover ${tab}: ${error.message}`) }
  }).finally(() => { delete running[tab] })
  return running[tab]
}

const old = (tab) => !saved[tab] || saved[tab].v !== VERSION || Date.now() - saved[tab].at > EVERY || saved[tab].key !== quickKey(tab)

// What a tab shows: the saved rows at once (never waiting), worked out again in the background when you've watched
// something new. The very first time there are none yet: pending says so, and the page asks again in a moment.
export async function forTab(tab) {
  if (!TABS.includes(tab)) return null
  if (old(tab)) work(tab)
  const r = saved[tab] || { because: [], genres: [], extra: [], pending: true }
  // Anything you've since watched or marked seen drops out at once.
  const keep = (m) => !seen.isSeen(m) && !progress[m.id]
  const clean = (rows) => rows.map((row) => ({ ...row, list: row.list.filter(keep) })).filter((row) => row.list.length)
  return { because: clean(r.because || []), genres: clean(r.genres || []), extra: clean(r.extra || []), hasTmdb: recs.hasTmdb(), pending: Boolean(r.pending) }
}
