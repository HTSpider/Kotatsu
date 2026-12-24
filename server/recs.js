// Recommended for you, on Home, Film & TV, Anime and Manga.
//  - Anime and manga: AniList's community recommendations for your AniList (anilist.recommend).
//  - Movies and shows: TMDB's recommendations for your Letterboxd favourites, best ratings, likes and recent watches
//    (seen.taste), plus what you watched in Kotatsu, when you've added a free TMDB key (Settings); without one, the
//    best-rated titles in the genres you rate highest (byGenres). Movies you've seen and shows you've started are left out.
// Worked out in the background a few times a day and kept on disk, so pages never wait for it. The phone app gets the
// PC's movies and shows through the cloud mailbox, and works out anime and manga itself.
import { settings, progress, loadFile, saveFile } from './store.js'
import * as anilist from './anilist.js'
import * as media from './media.js'
import * as seen from './seen.js'
import * as animeids from './animeids.js'
import { note } from './log.js'

const phoneApp = process.env.KOTATSU_PHONE_APP === '1'
const EVERY = 12 * 3600000
const saved = loadFile('recommended.json', {}) // { anime, manga, movies, shows: { at, list }, lookups: { 'title|year': [kind, tmdbId] } }
const store = () => { try { saveFile('recommended.json', saved) } catch { /* next time */ } }
// When the way movies and shows are picked changes, picks saved the old way are worked out again.
const PICKS_VERSION = 3
if (!phoneApp && saved.v !== PICKS_VERSION) { delete saved.movies; delete saved.shows; saved.v = PICKS_VERSION }
const KINDS = ['anime', 'manga', 'movies', 'shows']

// ----- TMDB -----
const tmdbKey = () => String(settings.tmdbKey || '').trim()
async function tmdb(route, params = {}) {
  const key = tmdbKey()
  const bearer = key.startsWith('eyJ') // the long "read access token" works as well as the short API key
  const url = new URL(`https://api.themoviedb.org/3${route}`)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v)
  if (!bearer) url.searchParams.set('api_key', key)
  const r = await fetch(url, { headers: bearer ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15000) })
  if (r.status === 401) throw new Error('TMDB refused the key.')
  if (!r.ok) throw new Error(`TMDB answered ${r.status}`)
  return r.json()
}
export async function checkKey() { await tmdb('/configuration') }

// A Letterboxd film on TMDB (searched once, then remembered). Letterboxd also lists some series, so a title that
// isn't a film is looked for among shows.
async function lookup(t, y) {
  saved.lookups ||= {}
  const k = `${t}|${y}`
  if (k in saved.lookups) return saved.lookups[k]
  let found = null
  const film = (await tmdb('/search/movie', { query: t, year: y })).results?.[0]
  if (film) found = ['movie', film.id]
  else {
    const show = (await tmdb('/search/tv', { query: t, first_air_date_year: y })).results?.[0]
    if (show) found = ['tv', show.id]
  }
  saved.lookups[k] = found
  return found
}

// What the movie and show picks are based on, strongest first (each with a weight).
function movieSeeds() {
  const t = seen.taste()
  const out = new Map()
  const put = (f, w) => { const k = `${f.t}|${f.y}`; out.set(k, { t: f.t, y: f.y, w: Math.max(w, out.get(k)?.w || 0) }) }
  for (const f of t.favourites) put(f, 3)
  for (const f of [...t.rated].sort((a, b) => b.r - a.r || String(b.d).localeCompare(String(a.d))).filter((f) => f.r >= 4).slice(0, 25)) put(f, f.r >= 5 ? 2.5 : f.r >= 4.5 ? 2 : 1.2)
  const rating = new Map(t.rated.map((f) => [`${f.t}|${f.y}`, f.r]))
  for (const f of t.recent.slice(0, 12)) { const r = rating.get(`${f.t}|${f.y}`); if (!r || r >= 3) put(f, 1 + (r >= 4 ? 0.5 : 0)) }
  for (const f of t.liked.slice(-15)) put(f, 1.5)
  const good = [...out.values()].sort((a, b) => b.w - a.w).slice(0, 35)
  // Films you rated low count against what's recommended for them (more of what you disliked ranks down).
  const bad = t.rated.filter((f) => f.r <= 2.5).slice(0, 15).map((f) => ({ t: f.t, y: f.y, w: f.r <= 1.5 ? -2 : -1.2 }))
  return [...good, ...bad]
}
// Movies and shows you watched in Kotatsu (by IMDb id), newest first.
const kotatsuSeeds = () => Object.values(progress).filter((p) => (p.type === 'movie' || p.type === 'series') && /^tt\d+$/.test(p.id))
  .sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 15)

async function moviesAndShows() {
  const tally = { movie: new Map(), tv: new Map() }
  const seeds = []
  for (const s of movieSeeds()) { const f = await lookup(s.t, s.y).catch(() => null); if (f) seeds.push({ kind: f[0], id: f[1], w: s.w }) }
  for (const p of kotatsuSeeds()) {
    const f = await tmdb(`/find/${p.id}`, { external_source: 'imdb_id' }).catch(() => null)
    const hit = f?.movie_results?.[0] ? ['movie', f.movie_results[0].id] : f?.tv_results?.[0] ? ['tv', f.tv_results[0].id] : null
    if (hit) seeds.push({ kind: hit[0], id: hit[1], w: p.finished ? 1.3 : 1 })
  }
  const own = new Set(seeds.map((s) => `${s.kind}:${s.id}`))
  for (const s of seeds) {
    // Two pages (40) per film: you've seen most of the obvious ones, so the first page alone leaves too few to rotate.
    // Plus TMDB's "similar" (same kind of story), counted at half weight, so there's always plenty to rotate through.
    const pages = await Promise.all([1, 2].map((page) => tmdb(`/${s.kind}/${s.id}/recommendations`, { page }).catch(() => null)))
    const similar = (await tmdb(`/${s.kind}/${s.id}/similar`).catch(() => null))?.results || []
    const recs = [...pages.flatMap((p) => p?.results || []).map((r, rank) => ({ r, rank, w: 1 })), ...similar.map((r, rank) => ({ r, rank, w: 0.5 }))]
    recs.forEach(({ r, rank, w }) => {
      const kind = r.media_type === 'tv' || (!r.media_type && s.kind === 'tv') ? 'tv' : 'movie'
      if (own.has(`${kind}:${r.id}`) || r.adult) return
      // Only titles plenty of people rated well (TMDB's own votes), so no 4.9 filler.
      if ((r.vote_average || 0) < 6.5 || (r.vote_count || 0) < (kind === 'tv' ? 150 : 400)) return
      const t = tally[kind].get(r.id) || { id: r.id, score: 0, rating: r.vote_average, animated: (r.genre_ids || []).includes(16) }
      // Mostly recent films in your history, so older titles count less (before 1980 much less).
      const year = Number(String(r.release_date || r.first_air_date || '').slice(0, 4)) || 2000
      const era = year >= 2000 ? 1 : year >= 1980 ? 0.6 : 0.3
      t.score += s.w * w * era * (1 - rank / 50)
      tally[kind].set(r.id, t)
    })
  }
  // A pool of the best (POOL), as Kotatsu's own cards (IMDb id + Cinemeta details); seen movies and started shows left
  // out. rotate() then picks the row from it.
  const finish = async (kind, max) => {
    const out = []
    // Ranked by how strongly your films point at it, times how well it's rated; cartoons at most a quarter of the pool.
    // (Most of the top ones you've already seen, so it looks further down until the pool is full.)
    const ranked = [...tally[kind].values()].map((t) => ({ ...t, score: t.score * (t.rating - 5.5) })).filter((t) => t.score > 0).sort((a, b) => b.score - a.score)
    let animated = 0
    for (const t of ranked.slice(0, max * 4)) {
      if (out.length >= max) break
      if (t.animated && animated + 1 > (out.length + 1) / 4) continue
      const tt = (await tmdb(`/${kind}/${t.id}/external_ids`).catch(() => null))?.imdb_id
      if (!tt || progress[tt]) continue
      const m = await media.meta(kind === 'tv' ? 'series' : 'movie', tt).catch(() => null)
      if (!m || (kind === 'movie' && seen.isSeen(m))) continue
      out.push({ id: m.id, type: m.type, name: m.name, english: m.english || undefined, year: m.year, poster: m.poster, background: m.background, logo: m.logo, rating: m.rating, genres: m.genres, description: m.description })
      if (t.animated) animated++
    }
    return out
  }
  const both = { movies: await finish('movie', POOL), shows: await finish('tv', POOL) }
  return withoutAnime(both)
}

// Anime (by the anime-lists IMDb ids, as in search) belongs on the Anime tab, not in Film & TV's picks.
async function withoutAnime({ movies, shows }) {
  const anime = await animeids.anilistFor([...movies, ...shows].map((m) => m.id)).catch(() => ({}))
  return { movies: movies.filter((m) => !anime[m.id]), shows: shows.filter((m) => !anime[m.id]) }
}

// ----- Always something new -----
// Each refresh picks the row (ROW cards) from a bigger pool of good fits (POOL, best first): titles not shown in the
// last week come first, the better fits more likely, so the row changes every time while staying on taste.
const ROW = 50
const POOL = 150
const SHOWN_FOR = 7 * 86400000
function rotate(pool) {
  saved.shown ||= {}
  const now = Date.now()
  for (const [id, at] of Object.entries(saved.shown)) if (now - at > 30 * 86400000) delete saved.shown[id]
  const recent = (m) => now - (saved.shown[m.id] || 0) < SHOWN_FOR
  // Random, leaning towards the front of the list (the best fits).
  const draw = (list, n) => {
    const left = [...list]
    const out = []
    while (out.length < n && left.length) out.push(left.splice(Math.floor(left.length * Math.random() ** 2), 1)[0])
    return out
  }
  const out = draw(pool.filter((m) => !recent(m)), ROW)
  if (out.length < ROW) out.push(...draw(pool.filter(recent), ROW - out.length))
  for (const m of out) saved.shown[m.id] = now
  const rank = new Map(pool.map((m, i) => [m.id, i]))
  return out.sort((a, b) => rank.get(a.id) - rank.get(b.id))
}

// ----- Without a TMDB key: well-rated movies and shows that fit your taste -----
// Candidates are IMDb's best-rated AND most popular titles per genre, plus this year's and last year's films (through
// Cinemeta, no key needed). Each genre gets a weight from what you actually watch and how you rate it: every film you've
// seen counts a little (what you choose to watch), 4 stars and up count a lot, and low ratings count AGAINST the genre
// (Bird Box and Backrooms at 2-2.5 push horror down). A candidate's fit is the average weight of its genres, times
// IMDb's rating and how much you watch films from its decade.
const GENRES = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Drama', 'Family', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'War', 'Biography', 'Sport']
async function byGenres() {
  const thisYear = new Date().getFullYear()
  // (Not the per-year lists: they're full of titles rated 9+ by a handful of people.)
  const asks = ['movie', 'series'].flatMap((type) => [undefined, ...GENRES].flatMap((genre) => [{ type, genre, sort: 'rating' }, { type, genre }]))
  const lists = await Promise.all(asks.map(({ type, ...q }) => media.catalog(type, q).then((l) => l.map((m) => ({ ...m, type }))).catch(() => [])))
  const all = [...new Map(lists.flat().map((m) => [m.id, m])).values()]

  const fav = new Set(seen.taste().favourites.map((f) => `${f.t}|${f.y}`.toLowerCase()))
  const weight = new Map() // genre -> { sum, n }
  const add = (genres, w) => { for (const g of genres) { const x = weight.get(g) || { sum: 0, n: 0 }; x.sum += w; x.n++; weight.set(g, x) } }
  let lovedMovies = 0
  let lovedAnimated = 0
  const decades = new Map() // how many films you've seen from each decade
  for (const m of all) {
    if (m.type === 'movie' && seen.isSeen(m)) {
      const d = Math.floor(yearOf(m.year) / 10) * 10
      decades.set(d, (decades.get(d) || 0) + 1)
      const r = seen.ratingOf(m)
      const w = fav.has(`${m.name}|${m.year}`.toLowerCase()) ? 4 : !r ? 0.4 : r >= 4.5 ? 3 : r >= 4 ? 2 : r >= 3.5 ? 1 : r >= 3 ? 0.2 : -2.5
      add(m.genres, w)
      if (w >= 2) { lovedMovies++; if (m.genres.includes('Animation')) lovedAnimated++ }
    } else if (m.type === 'series' && progress[m.id]) add(m.genres, progress[m.id].finished ? 1.5 : 1)
  }
  // A genre you've barely watched gets little weight either way (+3 evens out small counts).
  const genreFit = (g) => { const x = weight.get(g); return x ? x.sum / (x.n + 3) : 0 }
  const topDecade = Math.max(0, ...decades.values())
  const score = (m) => {
    const fit = m.genres.reduce((t, g) => t + genreFit(g), 0) / m.genres.length
    const quality = Math.max((Number(m.rating) || 6) - 5.5, 0.3)
    const fresh = yearOf(m.year) >= thisYear - 2 ? 1.15 : 1
    // Films from the decades you actually watch: mostly recent films means few 1940s classics.
    const era = Math.sqrt(((decades.get(Math.floor(yearOf(m.year) / 10) * 10) || 0) + 1) / (topDecade + 1))
    return fit * quality * fresh * era
  }
  // Animated titles share "action / adventure" with lots of live-action films, so they'd crowd the picks: kept to
  // about the share of your loved films that are animated (at least 1 in 20, at most 3 in 20). Anime goes to the Anime tab.
  const animatedShare = Math.min(0.15, Math.max(0.05, lovedAnimated / (lovedMovies || 1)))
  const anime = await animeids.anilistFor(all.map((m) => m.id)).catch(() => ({}))
  const pick = (type) => {
    const names = new Set()
    const ranked = all.filter((m) => m.type === type && m.genres.length && (Number(m.rating) || 0) >= 6.3 && !progress[m.id] && !anime[m.id] && !(type === 'movie' && seen.isSeen(m)))
      .map((m) => ({ m, s: score(m) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.m)
      .filter((m) => !names.has(m.name.toLowerCase()) && names.add(m.name.toLowerCase()))
    const out = []
    let animated = 0
    for (const m of ranked) {
      if (out.length >= POOL) break
      if (m.genres.includes('Animation')) { if (animated >= Math.round(POOL * animatedShare)) continue; animated++ }
      out.push(m)
    }
    return out
  }
  return { movies: pick('movie'), shows: pick('series') }
}
const yearOf = (y) => Number(String(y || '').slice(0, 4)) || 0

// ----- Working it out -----
let running = null
export function refresh({ force = false } = {}) {
  if (running) return running
  // Old after 12 hours; movie and show picks also when your Letterboxd taste has changed since (a new export).
  // v: picks saved before rows went to 50 are worked out again once.
  const old = (k) => force || !saved[k] || saved[k].v !== 2 || Date.now() - saved[k].at > EVERY || (/movies|shows/.test(k) && (seen.taste().at || 0) > saved[k].at)
  if (!KINDS.some(old)) return Promise.resolve()
  running = (async () => {
    for (const [k, type] of [['anime', 'ANIME'], ['manga', 'MANGA']]) {
      if (old(k) && settings.anilist?.token) {
        try { saved[k] = { at: Date.now(), v: 2, list: await anilist.inBackground(() => anilist.recommend(type)) } } catch (error) { note(`recommended ${k}: ${error.message}`) }
      }
    }
    if (!phoneApp && (old('movies') || old('shows'))) {
      try {
        // TMDB's "because you liked" picks with a key; without one (or if TMDB is down), the best in your genres.
        let r = tmdbKey() ? await moviesAndShows().catch((error) => { note(`recommended movies (TMDB): ${error.message}`); return null }) : null
        if (!r?.movies.length && !r?.shows.length) r = await byGenres()
        saved.pool = { movies: r.movies, shows: r.shows }
        saved.movies = { at: Date.now(), v: 2, list: rotate(r.movies) }
        saved.shows = { at: Date.now(), v: 2, list: rotate(r.shows) }
        note(`recommended: ${r.movies.length} movies, ${r.shows.length} shows`)
      } catch (error) { note(`recommended movies: ${error.message}`) }
    }
    store()
  })().finally(() => { running = null })
  return running
}

// ----- "Because you watched" (discover.js) -----
// TMDB's recommendations for one movie or show, as Kotatsu cards: by IMDb id (watched in Kotatsu) or by title and year
// (Letterboxd). Seen movies, started shows and anime are left out. Empty without a TMDB key.
const card = (m) => ({ id: m.id, type: m.type, name: m.name, english: m.english || undefined, year: m.year, poster: m.poster, background: m.background, logo: m.logo, rating: m.rating, genres: m.genres, description: m.description })
export const hasTmdb = () => Boolean(tmdbKey())
export async function becauseOf({ imdb, t, y }, max = 20) {
  if (!tmdbKey()) return []
  let hit = null
  if (imdb) {
    const f = await tmdb(`/find/${imdb}`, { external_source: 'imdb_id' })
    hit = f?.movie_results?.[0] ? ['movie', f.movie_results[0].id] : f?.tv_results?.[0] ? ['tv', f.tv_results[0].id] : null
  } else hit = await lookup(t, y)
  if (!hit) return []
  const [kind, id] = hit
  const pages = await Promise.all([1, 2, 3].map((page) => tmdb(`/${kind}/${id}/recommendations`, { page }).catch(() => null)))
  const list = pages.flatMap((p) => p?.results || [])
    .filter((r) => !r.adult && (r.vote_average || 0) >= 6 && (r.vote_count || 0) >= (kind === 'tv' ? 100 : 250))
  return toCards(list, kind, max)
}
// TMDB results as Kotatsu cards (IMDb id + Cinemeta details), up to max; seen movies, started shows and anime left out.
async function toCards(list, kind, max) {
  saved.imdbOf ||= {}
  const out = []
  for (const r of list) {
    if (out.length >= max) break
    const k = r.media_type === 'tv' || (!r.media_type && kind === 'tv') ? 'tv' : 'movie'
    const key = `${k}:${r.id}`
    if (!(key in saved.imdbOf)) saved.imdbOf[key] = (await tmdb(`/${k}/${r.id}/external_ids`).catch(() => null))?.imdb_id || null
    const tt = saved.imdbOf[key]
    if (!tt || progress[tt]) continue
    const m = await media.meta(k === 'tv' ? 'series' : 'movie', tt).catch(() => null)
    if (!m || (k === 'movie' && seen.isSeen(m))) continue
    out.push(card(m))
  }
  store()
  const anime = await animeids.anilistFor(out.map((m) => m.id)).catch(() => ({}))
  return out.filter((m) => !anime[m.id])
}
// New this year: this year's most popular movies and shows that plenty of people rated well (no animation: anime has
// its own tab). Two movies to one show. Empty without a TMDB key.
export async function newThisYear(max = 20) {
  if (!tmdbKey()) return []
  const year = new Date().getFullYear()
  const [films, shows] = await Promise.all([
    ...['movie', 'tv'].map(async (kind) => {
      // Two pages of each, so a long row fills up.
      const ask = (page) => tmdb(`/discover/${kind}`, kind === 'movie'
        ? { primary_release_year: year, sort_by: 'popularity.desc', 'vote_count.gte': 150, 'vote_average.gte': 6.3, without_genres: 16, page }
        : { first_air_date_year: year, sort_by: 'popularity.desc', 'vote_count.gte': 60, 'vote_average.gte': 6.5, without_genres: 16, page }).catch(() => null)
      const pages = await Promise.all([ask(1), ask(2)])
      return { results: pages.flatMap((p) => p?.results || []) }
    }),
  ])
  const [m, sh] = await Promise.all([toCards(films?.results || [], 'movie', Math.ceil(max * 2 / 3)), toCards(shows?.results || [], 'tv', Math.ceil(max / 3))])
  const out = []
  while (out.length < max && (m.length || sh.length)) { if (m.length) out.push(m.shift()); if (m.length && out.length < max) out.push(m.shift()); if (sh.length && out.length < max) out.push(sh.shift()) }
  return out
}

// Popular this week: TMDB's trending movies or shows of the last 7 days (three pages), as Kotatsu's cards, so the
// Popular rows change from week to week (Cinemeta's own top list barely moves). popularInGenre: a genre's movies or
// shows by TMDB's popularity, which counts the last few days too. Talk, news, reality and soap shows left out. Kept 6
// hours; null without a TMDB key, for a genre TMDB doesn't have, or when it can't be reached (Cinemeta's list then).
const SKIP_TV = new Set([10763, 10764, 10766, 10767])
const MOVIE_GENRE = { Action: 28, Adventure: 12, Animation: 16, Comedy: 35, Crime: 80, Documentary: 99, Drama: 18, Family: 10751, Fantasy: 14,
  History: 36, Horror: 27, Music: 10402, Musical: 10402, Mystery: 9648, Romance: 10749, 'Sci-Fi': 878, Thriller: 53, War: 10752, Western: 37 }
const TV_GENRE = { Action: 10759, Adventure: 10759, Animation: 16, Comedy: 35, Crime: 80, Documentary: 99, Drama: 18, Family: 10751,
  Fantasy: 10765, 'Sci-Fi': 10765, Mystery: 9648, War: 10768, Western: 37 }
const weekly = {}
async function tmdbCards(type, route, params, pageList = [1, 2, 3, 4, 5]) {
  const kind = type === 'series' ? 'tv' : 'movie'
  const cacheKey = `${route} ${JSON.stringify(params)} ${pageList}`
  const hit = weekly[cacheKey]
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.list
  const pages = await Promise.all(pageList.map((page) => tmdb(route, { ...params, page }).catch(() => null)))
  const found = pages.flatMap((p) => p?.results || []).filter((r) => !(r.genre_ids || []).some((g) => SKIP_TV.has(g)))
    .filter((r) => !(r.original_language === 'ja' && (r.genre_ids || []).includes(16))) // anime is on the Anime tab
  if (!found.length) return hit?.list || null
  saved.imdbOf ||= {}
  const out = new Array(found.length).fill(null)
  for (let i = 0; i < found.length; i += 10) {
    await Promise.all(found.slice(i, i + 10).map(async (r, j) => {
      const key = `${kind}:${r.id}`
      if (!(key in saved.imdbOf)) saved.imdbOf[key] = (await tmdb(`/${kind}/${r.id}/external_ids`).catch(() => null))?.imdb_id || null
      const tt = saved.imdbOf[key]
      const m = tt && await media.meta(type, tt).catch(() => null)
      if (m) out[i + j] = card(m)
    }))
  }
  store()
  const ids = new Set()
  const list = out.filter((m) => m && !ids.has(m.id) && ids.add(m.id))
  weekly[cacheKey] = { at: Date.now(), list }
  return list
}
export async function popularThisWeek(type) {
  if (!tmdbKey() || (type !== 'movie' && type !== 'series')) return null
  return tmdbCards(type, `/trending/${type === 'series' ? 'tv' : 'movie'}/week`, {})
}
export async function popularInGenre(type, genre) {
  const id = (type === 'series' ? TV_GENRE : MOVIE_GENRE)[genre]
  if (!tmdbKey() || !id || (type !== 'movie' && type !== 'series')) return null
  return tmdbCards(type, `/discover/${type === 'series' ? 'tv' : 'movie'}`, { with_genres: id, sort_by: 'popularity.desc', 'vote_count.gte': 100 })
}

// Themes (Film & TV's Theme filter: heist, martial arts...): TMDB's keywords, which go much finer than genres. Each
// theme is one or more keyword names (any of them counts); their ids are looked up once and remembered. The other
// filters picked go along (genre, year, rating, order), and each page of results is three of TMDB's. null without a
// TMDB key.
export const THEMES = {
  Heist: ['heist', 'bank robbery'], 'Martial arts': ['martial arts', 'kung fu'], Superhero: ['superhero'],
  Spy: ['spy', 'espionage', 'secret agent'], Assassin: ['assassin', 'hitman'], Gangster: ['gangster', 'mafia', 'organized crime'],
  Cop: ['police', 'detective', 'cop'], 'Serial killer': ['serial killer'], Revenge: ['revenge'], Prison: ['prison', 'prison escape'],
  'Con artist': ['con artist', 'swindle'], Hacker: ['hacker', 'hacking'], Conspiracy: ['conspiracy'], Courtroom: ['courtroom', 'lawyer'],
  'Car chase & racing': ['car chase', 'car race', 'street racing'], Survival: ['survival'], Disaster: ['disaster', 'natural disaster'],
  'Post-apocalyptic': ['post-apocalyptic future', 'apocalypse'], Dystopia: ['dystopia'], Cyberpunk: ['cyberpunk'], 'Time travel': ['time travel'],
  'Time loop': ['time loop'], Space: ['space', 'outer space', 'space travel'], Aliens: ['alien', 'alien invasion'], 'Robots & AI': ['robot', 'artificial intelligence (a.i.)'],
  'Monster & kaiju': ['monster', 'kaiju', 'giant monster'], Dinosaurs: ['dinosaur'], Zombies: ['zombie'], Vampires: ['vampire'], Werewolves: ['werewolf'],
  Ghosts: ['ghost', 'haunted house'], Witches: ['witch', 'witchcraft'], Demons: ['demon', 'possession', 'exorcism'], Slasher: ['slasher'],
  'Found footage': ['found footage'], 'Psychological': ['psychological thriller'], 'Twist ending': ['plot twist', 'twist ending'],
  Mythology: ['mythology', 'greek mythology', 'norse mythology'], Dragons: ['dragon'], 'Sword & sorcery': ['sword and sorcery', 'magic'],
  Pirates: ['pirate'], Samurai: ['samurai'], 'World War II': ['world war ii'], 'Cold War': ['cold war'], Military: ['military', 'soldier'],
  'Based on a true story': ['based on true story'], 'Based on a book': ['based on novel or book'], 'Based on a comic': ['based on comic'],
  'Coming of age': ['coming of age'], 'High school': ['high school'], Sports: ['sports', 'underdog'], Boxing: ['boxing'],
  'Road trip': ['road trip'], 'Treasure hunt': ['treasure hunt'], Christmas: ['christmas'], 'Dark comedy': ['dark comedy'],
  'Romantic comedy': ['romantic comedy'], 'Feel-good': ['feel good', 'heartwarming', 'uplifting'], Mockumentary: ['mockumentary'], 'Video games': ['based on video game', 'video game'],
}
async function keywordIds(names) {
  saved.keywords ||= {}
  const ids = []
  for (const name of names) {
    if (!(name in saved.keywords)) {
      const found = (await tmdb('/search/keyword', { query: name }).catch(() => null))?.results
      if (!found) continue // TMDB not reached: asked again next time
      saved.keywords[name] = found.find((k) => k.name.toLowerCase() === name)?.id ?? null
    }
    if (saved.keywords[name]) ids.push(saved.keywords[name])
  }
  store()
  return ids
}
export async function themed(type, { theme, genre, year, minRating, sort, page = 1 } = {}) {
  if (!tmdbKey() || !THEMES[theme] || (type !== 'movie' && type !== 'series')) return null
  const tv = type === 'series'
  const ids = await keywordIds(THEMES[theme])
  if (!ids.length) return []
  const genreId = genre ? (tv ? TV_GENRE : MOVIE_GENRE)[genre] : undefined
  if (genre && !genreId) return [] // a genre TMDB doesn't have for this kind (Game-Show...)
  const when = tv ? 'first_air_date' : 'primary_release_date'
  const params = {
    with_keywords: ids.join('|'), with_genres: genreId,
    sort_by: sort === 'rating' ? 'vote_average.desc' : sort === 'newest' ? `${when}.desc` : sort === 'oldest' ? `${when}.asc` : 'popularity.desc',
    // Enough votes that the order means something (fewer needed for shows and for one year).
    'vote_count.gte': sort === 'rating' ? (tv ? 100 : 300) : year ? 10 : 40,
    'vote_average.gte': minRating || undefined,
    [tv ? 'first_air_date_year' : 'primary_release_year']: year || undefined,
    [`${when}.lte`]: new Date().toISOString().slice(0, 10), // out already
  }
  const first = (page - 1) * 3 + 1
  return (await tmdbCards(type, `/discover/${tv ? 'tv' : 'movie'}`, params, [first, first + 1, first + 2])) || []
}

// Genres you like most, from the pool of picks made for your taste (most common first).
export function tasteGenres() {
  const count = new Map()
  for (const m of [...(saved.pool?.movies || []), ...(saved.pool?.shows || [])]) for (const g of m.genres || []) count.set(g, (count.get(g) || 0) + 1)
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g)
}

// What a page shows: the saved picks at once (the first time ever, it waits a few seconds for them).
export async function forPage(kind) {
  if (!KINDS.includes(kind)) return []
  const pending = refresh()
  if (!saved[kind]) await Promise.race([pending, new Promise((r) => setTimeout(r, 4000))])
  const list = saved[kind]?.list || []
  // Things you've since watched, started or marked seen drop out at once.
  return list.filter((m) => !seen.isSeen(m) && !(/movies|shows/.test(kind) && progress[m.id]))
}

// The cloud mailbox: the PC's movie and show picks go to the phone.
export const pickMark = () => `${saved.movies?.at || 0}:${saved.shows?.at || 0}`
export const picks = () => ({ movies: saved.movies || null, shows: saved.shows || null })
export function takePicks(p) {
  if (!phoneApp || !p) return
  for (const k of ['movies', 'shows']) if (p[k]?.at > (saved[k]?.at || 0)) saved[k] = p[k]
  store()
}

// Every start draws a new row from the saved pool at once (titles since seen or started left out), so the picks are
// new each time you open Kotatsu, not only when they're worked out again.
if (!phoneApp && saved.pool && saved.movies && saved.shows) {
  const still = (m) => !seen.isSeen(m) && !progress[m.id]
  saved.movies = { ...saved.movies, list: rotate(saved.pool.movies.filter(still)) }
  saved.shows = { ...saved.shows, list: rotate(saved.pool.shows.filter(still)) }
  store()
}
setTimeout(() => refresh().catch(() => {}), 20000)
setInterval(() => refresh().catch(() => {}), 60 * 60000)

// The English title logo from TMDB (metahub sometimes serves another language's: One Night Only came up as
// "Juste pour une nuit"). Looked up once per title and kept on disk; null when TMDB has no English one.
const logoLookups = new Map()
export function englishLogo(imdb, type) {
  saved.logos ||= {}
  if (imdb in saved.logos) return Promise.resolve(saved.logos[imdb])
  if (!tmdbKey()) return Promise.resolve(null)
  if (!logoLookups.has(imdb)) {
    logoLookups.set(imdb, (async () => {
      const found = await tmdb(`/find/${imdb}`, { external_source: 'imdb_id' })
      const hit = (type === 'series' ? found.tv_results : found.movie_results)?.[0] || found.movie_results?.[0] || found.tv_results?.[0]
      let url = null
      if (hit) {
        const kind = found.tv_results?.[0] === hit ? 'tv' : 'movie'
        const images = await tmdb(`/${kind}/${hit.id}/images`, { include_image_language: 'en' })
        const logo = (images.logos || []).filter((l) => l.iso_639_1 === 'en').sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0))[0]
        if (logo) url = `https://image.tmdb.org/t/p/w500${logo.file_path}`
      }
      saved.logos[imdb] = url
      store()
      return url
    })().finally(() => logoLookups.delete(imdb)))
  }
  return logoLookups.get(imdb)
}
