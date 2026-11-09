// AniList: your anime list and progress, plus browsing and search. https://anilist.gitbook.io/anilist-apiv2-docs
import { settings, saveSettings, loadFile, saveFile } from './store.js'

const API = 'https://graphql.anilist.co'
const MEDIA = `id idMal title { userPreferred romaji english native } synonyms coverImage { extraLarge large color } bannerImage
  episodes status format season seasonYear averageScore genres duration countryOfOrigin
  nextAiringEpisode { episode airingAt } startDate { year }`

const cache = new Map()
// The last answer to each question, on disk: when AniList is slow or down, pages show these instead of an error.
const lastGood = loadFile('anilist-last.json', {})
let saveLater = null
function remember(key, value) {
  lastGood[key] = { at: Date.now(), value }
  const keys = Object.keys(lastGood)
  if (keys.length > 300) for (const k of keys.sort((a, b) => lastGood[a].at - lastGood[b].at).slice(0, keys.length - 300)) delete lastGood[k]
  clearTimeout(saveLater)
  saveLater = setTimeout(() => { try { saveFile('anilist-last.json', lastGood) } catch { /* next time */ } }, 2000)
}

// Pages never wait on AniList when Kotatsu already has an answer: the saved one is shown at once and a fresh
// one is fetched in the background (used next time). Only questions with no saved answer, or about your own list
// right after you changed it, wait for AniList. Identical questions asked at the same moment share one request,
// and when AniList says "slow down" (it limits how often it may be asked), Kotatsu waits before asking again.
const inflight = new Map()
const dirty = new Set()
let coolUntil = 0

async function request(query, variables, token, asking) {
  if (asking && Date.now() < coolUntil) throw new Error('AniList is busy right now. Try again in a minute.')
  let response
  try {
    response = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(asking ? 8000 : 20000),
    })
  } catch {
    throw new Error("AniList isn't answering right now. Try again in a minute.")
  }
  if (response.status === 429) {
    coolUntil = Date.now() + (Number(response.headers.get('retry-after')) || 60) * 1000
    throw new Error('AniList is busy right now. Try again in a minute.')
  }
  if (response.status >= 500) throw new Error('AniList is having problems right now. Try again in a minute.')
  const data = await response.json().catch(() => ({}))
  if (response.status === 401 || data.errors?.some((e) => e.status === 401 || /invalid token/i.test(e.message))) {
    // The login ran out or was removed on AniList's side.
    if (settings.anilist) {
      settings.anilist = null
      saveSettings()
    }
    throw new Error('Your AniList login has expired. Log in again in Settings.')
  }
  if (!response.ok || data.errors) throw new Error(data.errors?.[0]?.message || `AniList answered ${response.status}`)
  return data.data
}

function refresh(key, query, variables, token) {
  if (inflight.has(key)) return inflight.get(key)
  const pending = request(query, variables, token, true)
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      remember(key, value)
      dirty.delete(key)
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, pending)
  return pending
}

// Test copies (see main.js) read your AniList but never change it.
const TESTING = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
async function gql(query, variables = {}, { auth = true, keepFor = 0 } = {}) {
  const token = auth ? settings.anilist?.token : null
  if (/^\s*mutation/.test(query)) {
    if (TESTING) throw new Error('Test copies never change your AniList.')
    return request(query, variables, token, false)
  }
  const key = JSON.stringify([query, variables, Boolean(token)])
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < keepFor && !dirty.has(key)) return hit.value
  const saved = lastGood[key]
  if (saved && !dirty.has(key)) {
    if (Date.now() - saved.at > keepFor) refresh(key, query, variables, token).catch(() => {})
    return saved.value
  }
  try {
    return await refresh(key, query, variables, token)
  } catch (error) {
    if (saved) return saved.value
    throw error
  }
}

// After you change your list, questions about it wait for a fresh answer once (the saved one is out of date).
const forget = () => {
  for (const key of cache.keys()) if (key.includes('MediaListCollection') || key.includes('mediaListEntry')) cache.delete(key)
  for (const key of Object.keys(lastGood)) if (key.includes('MediaListCollection') || key.includes('mediaListEntry')) dirty.add(key)
}

export function brief(m) {
  return {
    id: m.id,
    mal: m.idMal || null,
    type: 'anime',
    name: m.title.userPreferred || m.title.romaji || m.title.english,
    english: m.title.english,
    romaji: m.title.romaji,
    synonyms: (m.synonyms || []).slice(0, 12),
    native: m.title.native,
    poster: m.coverImage?.extraLarge || m.coverImage?.large || null,
    color: m.coverImage?.color || null,
    background: m.bannerImage || null,
    episodes: m.episodes,
    aired: m.nextAiringEpisode ? m.nextAiringEpisode.episode - 1 : m.episodes,
    nextAiring: m.nextAiringEpisode || null,
    status: m.status,
    format: m.format,
    season: m.season,
    year: m.seasonYear || m.startDate?.year || '',
    score: m.averageScore || null,
    genres: m.genres || [],
    duration: m.duration,
    country: m.countryOfOrigin,
  }
}

// ----- Logging in -----

export async function useToken(token) {
  settings.anilist = { token }
  const { Viewer } = await gql('{ Viewer { id name avatar { large } } }')
  settings.anilist = { token, userId: Viewer.id, name: Viewer.name, avatar: Viewer.avatar?.large || null }
  saveSettings()
  forget()
  return account()
}

export function account() {
  const a = settings.anilist
  return a?.token ? { loggedIn: true, name: a.name, avatar: a.avatar } : { loggedIn: false, clientId: settings.anilistClientId || '' }
}

export function logOut() {
  settings.anilist = null
  saveSettings()
  forget()
}

// ----- Your list -----

const STATUSES = ['CURRENT', 'REPEATING', 'PLANNING', 'COMPLETED', 'PAUSED', 'DROPPED']

export async function myList() {
  if (!settings.anilist?.token) return null
  const data = await gql(`query ($u: Int) { MediaListCollection(userId: $u, type: ANIME) {
      lists { entries { status progress score(format: POINT_10_DECIMAL) updatedAt media { ${MEDIA} } } } } }`,
  { u: settings.anilist.userId }, { keepFor: 60 * 1000 })
  const entries = data.MediaListCollection.lists.flatMap((l) => l.entries)
  return entries
    .filter((e) => STATUSES.includes(e.status))
    .map((e) => ({ ...brief(e.media), list: { status: e.status, progress: e.progress, score: e.score, updated: e.updatedAt } }))
    .sort((a, b) => b.list.updated - a.list.updated)
}

export async function save(mediaId, { status, progress, repeat }) {
  if (!settings.anilist?.token) throw new Error('Log in to AniList in Settings first.')
  const data = await gql(`mutation ($id: Int, $status: MediaListStatus, $progress: Int, $repeat: Int) {
      SaveMediaListEntry(mediaId: $id, status: $status, progress: $progress, repeat: $repeat) { status progress } }`,
  { id: mediaId, status, progress, repeat })
  forget()
  return data.SaveMediaListEntry
}

// ----- Browsing -----

// AniList's search goes by spelling: "yugioh" misses Yu☆Gi☆Oh! 5D's, which "yu gi oh" finds. When the titles found
// spell what you typed with its words apart, that spelling is searched too and the two lists are put together.
function respelling(query, found) {
  const squash = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '')
  const want = squash(query)
  if (want.length < 3) return null
  const typed = String(query).normalize('NFKC').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(' ')
  for (const m of found.slice(0, 5)) {
    for (const title of [m.name, m.romaji, m.english]) {
      const words = String(title || '').normalize('NFKC').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
      let joined = ''
      for (let k = 0; k < words.length && joined.length < want.length; k++) {
        joined += words[k]
        if (joined === want) {
          const spelled = words.slice(0, k + 1).join(' ')
          return spelled !== typed ? spelled : null
        }
      }
    }
  }
  return null
}
async function searchBoth(run, search) {
  const found = await run(search)
  const other = respelling(search, found)
  if (!other) return found
  const more = await run(other).catch(() => [])
  const seen = new Set(found.map((m) => m.id))
  return [...found, ...more.filter((m) => !seen.has(m.id))]
}

export async function browse(options = {}) {
  if (options.search) return searchBoth((search) => browseOnce({ ...options, search }), options.search)
  return browseOnce(options)
}
// The search filters (any mix, with or without words): genre, year, season, format, status, country, and the order.
const filterVars = ({ genre, year, season, format, status, country }) => {
  const y = Number(year) || null
  return {
    genre: genre || undefined, season: season || undefined, format: format || undefined, status: status || undefined, country: country || undefined,
    // A season goes with its year; a year on its own is anything that started that year (films and OVAs too).
    year: season && y ? y : undefined, from: !season && y ? y * 10000 : undefined, to: !season && y ? (y + 1) * 10000 : undefined,
  }
}
const FILTER_ARGS = '$genre: String, $season: MediaSeason, $year: Int, $from: FuzzyDateInt, $to: FuzzyDateInt, $format: MediaFormat, $status: MediaStatus, $country: CountryCode'
const FILTER_USE = 'genre: $genre, season: $season, seasonYear: $year, startDate_greater: $from, startDate_lesser: $to, format: $format, status: $status, countryOfOrigin: $country'
const filtered = (o) => Boolean(o.genre || o.year || o.season || o.format || o.status || o.country)
async function browseOnce({ sort, search, genre, season, seasonYear, year, format, status, country } = {}) {
  const f = filterVars({ genre, season, year: year || seasonYear, format, status, country })
  const data = await gql(`query ($sort: [MediaSort], $search: String, $perPage: Int, ${FILTER_ARGS}) {
      Page(perPage: $perPage) { media(type: ANIME, sort: $sort, search: $search, ${FILTER_USE}, isAdult: false) { ${MEDIA} } } }`,
  { sort: sort || (search ? 'SEARCH_MATCH' : 'TRENDING_DESC'), search: search || undefined, perPage: filtered({ genre, season, year, format, status, country }) ? 50 : 30, ...f }, { auth: false, keepFor: 10 * 60 * 1000 })
  return data.Page.media.map(brief)
}

export async function byIds(ids) {
  if (!ids.length) return []
  const data = await gql(`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: ANIME) { ${MEDIA} } } }`,
    { ids: ids.slice(0, 50).map(Number) }, { auth: false, keepFor: 30 * 60 * 1000 })
  return data.Page.media.map(brief)
}

export function thisSeason(now = new Date()) {
  const month = now.getMonth()
  const season = month < 3 ? 'WINTER' : month < 6 ? 'SPRING' : month < 9 ? 'SUMMER' : 'FALL'
  return { season, seasonYear: now.getFullYear() }
}

export async function media(id) {
  const loggedIn = Boolean(settings.anilist?.token)
  const data = await gql(`query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA} description(asHtml: false)
      studios(isMain: true) { nodes { name } } ${loggedIn ? 'mediaListEntry { status progress repeat score(format: POINT_10_DECIMAL) }' : ''}
      relations { edges { relationType node { id type format title { userPreferred } coverImage { large } } } } } }`,
  { id: Number(id) }, { keepFor: 30 * 1000 })
  const m = data.Media
  return {
    ...brief(m),
    description: (m.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim(),
    studios: (m.studios?.nodes || []).map((s) => s.name),
    list: m.mediaListEntry || null,
    loggedIn,
    related: (m.relations?.edges || [])
      .filter((e) => e.node.type === 'ANIME' && ['PREQUEL', 'SEQUEL', 'SIDE_STORY', 'SPIN_OFF', 'PARENT', 'ALTERNATIVE'].includes(e.relationType))
      .map((e) => ({ id: e.node.id, type: 'anime', relation: e.relationType, name: e.node.title.userPreferred, poster: e.node.coverImage?.large, format: e.node.format })),
  }
}

// ----- Manga -----

const MANGA = `id title { userPreferred romaji english native } coverImage { extraLarge large color } bannerImage
  chapters volumes status format averageScore genres countryOfOrigin startDate { year }`

export function mangaBrief(m) {
  return {
    id: m.id,
    type: 'manga',
    name: m.title.userPreferred || m.title.romaji || m.title.english,
    romaji: m.title.romaji,
    english: m.title.english,
    native: m.title.native,
    poster: m.coverImage?.extraLarge || m.coverImage?.large || null,
    background: m.bannerImage || null,
    chapters: m.chapters,
    volumes: m.volumes,
    status: m.status,
    format: m.format,
    year: m.startDate?.year || '',
    score: m.averageScore || null,
    genres: m.genres || [],
    country: m.countryOfOrigin,
  }
}

export async function myMangaList() {
  if (!settings.anilist?.token) return null
  const data = await gql(`query ($u: Int) { MediaListCollection(userId: $u, type: MANGA) {
      lists { entries { status progress updatedAt media { ${MANGA} } } } } }`,
  { u: settings.anilist.userId }, { keepFor: 60 * 1000 })
  return data.MediaListCollection.lists.flatMap((l) => l.entries)
    .filter((e) => STATUSES.includes(e.status))
    .map((e) => ({ ...mangaBrief(e.media), list: { status: e.status, progress: e.progress, updated: e.updatedAt } }))
    .sort((a, b) => b.list.updated - a.list.updated)
}

export async function browseManga(options = {}) {
  if (options.search) return searchBoth((search) => browseMangaOnce({ ...options, search }), options.search)
  return browseMangaOnce(options)
}
async function browseMangaOnce({ sort, search, genre, year, format, status, country } = {}) {
  const f = filterVars({ genre, year, format, status, country })
  const data = await gql(`query ($sort: [MediaSort], $search: String, $perPage: Int, ${FILTER_ARGS}) {
      Page(perPage: $perPage) { media(type: MANGA, sort: $sort, search: $search, ${FILTER_USE}, isAdult: false) { ${MANGA} } } }`,
  { sort: sort || (search ? 'SEARCH_MATCH' : 'TRENDING_DESC'), search: search || undefined, perPage: filtered({ genre, year, format, status, country }) ? 50 : 30, ...f }, { auth: false, keepFor: 10 * 60 * 1000 })
  return data.Page.media.map(mangaBrief)
}

export async function mangaByIds(ids) {
  if (!ids.length) return []
  const data = await gql(`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: MANGA) { ${MANGA} } } }`,
    { ids: ids.slice(0, 50).map(Number) }, { auth: false, keepFor: 30 * 60 * 1000 })
  return data.Page.media.map(mangaBrief)
}

export async function mangaMedia(id) {
  const loggedIn = Boolean(settings.anilist?.token)
  const data = await gql(`query ($id: Int) { Media(id: $id, type: MANGA) { ${MANGA} description(asHtml: false)
      staff(perPage: 3) { nodes { name { full } } } ${loggedIn ? 'mediaListEntry { status progress repeat }' : ''}
      relations { edges { relationType node { id type format title { userPreferred } coverImage { large } } } } } }`,
  { id: Number(id) }, { keepFor: 30 * 1000 })
  const m = data.Media
  return {
    ...mangaBrief(m),
    description: (m.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim(),
    authors: (m.staff?.nodes || []).map((s) => s.name.full),
    list: m.mediaListEntry || null,
    loggedIn,
    related: (m.relations?.edges || []).filter((e) => ['PREQUEL', 'SEQUEL', 'SIDE_STORY', 'SPIN_OFF', 'ADAPTATION', 'ALTERNATIVE'].includes(e.relationType))
      .map((e) => ({ id: e.node.id, type: e.node.type === 'ANIME' ? 'anime' : 'manga', relation: e.relationType, name: e.node.title.userPreferred, poster: e.node.coverImage?.large, format: e.node.format })),
  }
}
