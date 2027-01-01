// AniList: your anime list and progress, plus browsing and search. https://anilist.gitbook.io/anilist-apiv2-docs
import { settings, saveSettings, loadFile, saveBig } from './store.js'
import { looseSearch } from './lenient.js'
import { AsyncLocalStorage } from 'node:async_hooks'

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
  saveLater = setTimeout(() => saveBig('anilist-last.json', lastGood), 2000)
}

// Pages never wait on AniList when Kotatsu already has an answer: the saved one is shown at once and a fresh
// one is fetched in the background (used next time). Only questions with no saved answer, or about your own list
// right after you changed it, wait for AniList. Identical questions asked at the same moment share one request,
// and when AniList says "slow down" (it limits how often it may be asked), Kotatsu waits before asking again.
const inflight = new Map()
const dirty = new Set()
let coolUntil = 0

// ----- Pacing -----
// AniList allows so many requests a minute (X-RateLimit-Limit: 90 normally, 30 when it's under load), and one
// "slow down" locks Kotatsu out for a minute. So requests are paced to stay under the limit: what a page you're
// looking at asks goes first, at once while there's room; background work (Recommended, Because you read, genre
// rows, refreshing saved answers) is spread out over the minute and waits behind it.
// (2026-12-01: opening Manga rebuilt its rows in a burst of 30+ requests, AniList said slow down, and manga
// pages not yet saved showed "AniList is busy".)
const quiet = new AsyncLocalStorage()
export const inBackground = (fn) => quiet.run(true, fn)
let limit = 30
const sent = [] // when each request of the last minute went out (the oldest first)
const queue = [] // tickets waiting for room: { fg, go, fail, timer }
let lastQuiet = 0
let pumpTimer = null
const budget = () => Math.max(5, limit - 5) // a few kept spare, for AniList's own counting and the phone
const PAGE_WAIT = 10000 // a page waits this long for room, then says AniList is busy
const busy = () => new Error('AniList is busy right now. Try again in a minute.')

function pump() {
  clearTimeout(pumpTimer)
  pumpTimer = null
  while (queue.length) {
    const now = Date.now()
    while (sent.length && now - sent[0] >= 60000) sent.shift()
    const i = queue.findIndex((t) => t.fg)
    const next = queue[i < 0 ? 0 : i]
    let wait = Math.max(coolUntil - now, sent.length < budget() ? 0 : sent[0] + 60000 - now)
    // Background work keeps to half the minute, so a page you open (a pill, a title) always finds room at once
    // instead of waiting behind it.
    const half = Math.max(2, Math.floor(budget() / 2))
    if (!next.fg) wait = Math.max(wait, lastQuiet + 60000 / half - now, sent.length < half ? 0 : sent[sent.length - half] + 60000 - now)
    if (wait > 0) {
      pumpTimer = setTimeout(pump, wait + 50)
      pumpTimer.unref?.() // waiting background work never keeps Kotatsu (or a test) from closing
      return
    }
    queue.splice(queue.indexOf(next), 1)
    clearTimeout(next.timer)
    sent.push(now)
    if (!next.fg) lastQuiet = now
    next.go()
  }
}

function slot(ticket) {
  return new Promise((go, fail) => {
    Object.assign(ticket, { go, fail })
    if (ticket.fg) ticket.timer = setTimeout(() => { queue.splice(queue.indexOf(ticket), 1); fail(busy()) }, PAGE_WAIT)
    queue.push(ticket)
    pump()
  })
}

// AniList says how many it still allows this minute; other things asking from this PC count too.
function heard(headers) {
  const said = Number(headers.get('x-ratelimit-limit'))
  if (said > 0) limit = said
  const left = Number(headers.get('x-ratelimit-remaining'))
  if (!Number.isFinite(left) || headers.get('x-ratelimit-remaining') === null) return
  const now = Date.now()
  while (sent.length && now - sent[0] >= 60000) sent.shift()
  for (let n = limit - left - sent.length; n > 0; n--) sent.push(now - 30000)
  sent.sort((a, b) => a - b)
}

async function request(query, variables, token, asking, ticket = { fg: asking }, retried = false) {
  await slot(ticket)
  let response
  try {
    response = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(asking ? 8000 : 20000),
    })
  } catch {
    throw new Error(globalThis.kotatsuOffline?.() ? "You're offline, and this page hasn't been saved on this phone yet." : "AniList isn't answering right now. Try again in a minute.")
  }
  heard(response.headers)
  if (response.status === 429) {
    coolUntil = Date.now() + (Number(response.headers.get('retry-after')) || 60) * 1000
    // Asked again once when there's room: a page waits up to PAGE_WAIT for it, background work as long as it takes.
    if (!retried) return request(query, variables, token, asking, { fg: ticket.fg }, true)
    throw busy()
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

// background: refreshing a saved answer, or asked from inBackground; a page asking the same moves it to the front.
function refresh(key, query, variables, token, background = false) {
  const fg = !background && !quiet.getStore()
  const have = inflight.get(key)
  if (have) {
    if (fg && !have.ticket.fg) {
      have.ticket.fg = true
      pump()
    }
    return have.pending
  }
  const ticket = { fg }
  const pending = request(query, variables, token, true, ticket)
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      remember(key, value)
      dirty.delete(key)
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, { pending, ticket })
  return pending
}

// Test copies (see main.js) read your AniList but never change it.
const TESTING = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
async function gql(query, variables = {}, { auth = true, keepFor = 0 } = {}) {
  const token = auth ? settings.anilist?.token : null
  if (/^\s*mutation/.test(query)) {
    if (TESTING) throw new Error('Test copies never change your AniList.')
    return request(query, variables, token, false, { fg: true })
  }
  const key = JSON.stringify([query, variables, Boolean(token)])
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < keepFor && !dirty.has(key)) return hit.value
  const saved = lastGood[key]
  if (saved && !dirty.has(key)) {
    if (Date.now() - saved.at > keepFor) refresh(key, query, variables, token, true).catch(() => {})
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
  for (const key of cache.keys()) if (key.includes('MediaList') || key.includes('mediaListEntry')) cache.delete(key)
  for (const key of Object.keys(lastGood)) if (key.includes('MediaList') || key.includes('mediaListEntry')) dirty.add(key)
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

// Takes an anime or manga off your AniList list altogether (Planning's remove button).
export async function remove(mediaId) {
  if (!settings.anilist?.token) throw new Error('Log in to AniList in Settings first.')
  const data = await gql(`query ($id: Int, $u: Int) { MediaList(mediaId: $id, userId: $u) { id } }`, { id: mediaId, u: settings.anilist.userId }).catch(() => null)
  const entry = data?.MediaList?.id
  if (entry) await gql(`mutation ($e: Int) { DeleteMediaListEntry(id: $e) { deleted } }`, { e: entry })
  forget()
  return { removed: Boolean(entry) }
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
  let found = await run(search)
  const other = respelling(search, found)
  if (other) {
    const more = await run(other).catch(() => [])
    const seen = new Set(found.map((m) => m.id))
    found = [...found, ...more.filter((m) => !seen.has(m.id))]
  }
  return found.length >= 3 ? found : [...found, ...(await lenient(run, search, found))]
}

// ----- Lenient search ----- (lenient.js: a search that finds little is tried again with the words cut shorter)
async function lenient(run, search, found) {
  return looseSearch(run, search, found, (m) => [m.name, m.romaji, m.english, m.native, ...(m.synonyms || [])])
}

export async function browse(options = {}) {
  if (options.search && (options.page || 1) > 1) return browseOnce(options) // more of the same search (no respelling)
  if (options.search) return searchBoth((search) => browseOnce({ ...options, search }), options.search)
  return browseOnce(options)
}
// The search filters (any mix, with or without words): genre, year, season, format, status, country, and the order.
// Webtoons (long vertical strips, from any country) are AniList's "Long Strip" tag; a theme picked as well must also fit.
const filterVars = ({ genre, year, season, format, status, country, tag, minScore, source, webtoon }) => {
  const y = Number(year) || null
  if (webtoon && !tag) return { ...filterVars({ genre, year, season, format, status, country, minScore, source }), tag: 'Long Strip', tagRank: 60 }
  return {
    genre: genre || undefined, season: season || undefined, format: format || undefined, status: status || undefined, country: country || undefined,
    tag: tag || undefined, tagRank: tag ? 70 : undefined, minScore: Number(minScore) || undefined, source: source || undefined, // a theme has to be a big part of it
    // A season goes with its year; a year on its own is anything that started that year (films and OVAs too).
    year: season && y ? y : undefined, from: !season && y ? y * 10000 : undefined, to: !season && y ? (y + 1) * 10000 : undefined,
  }
}
const FILTER_ARGS = '$genre: String, $season: MediaSeason, $year: Int, $from: FuzzyDateInt, $to: FuzzyDateInt, $format: MediaFormat, $status: MediaStatus, $country: CountryCode, $tag: String, $minScore: Int, $source: MediaSource, $tagRank: Int, $page: Int'
const FILTER_USE = 'genre: $genre, season: $season, seasonYear: $year, startDate_greater: $from, startDate_lesser: $to, format: $format, status: $status, countryOfOrigin: $country, tag: $tag, minimumTagRank: $tagRank, averageScore_greater: $minScore, source: $source'
async function browseOnce({ sort, search, genre, season, seasonYear, year, format, status, country, tag, minScore, source, page } = {}) {
  const f = filterVars({ genre, season, year: year || seasonYear, format, status, country, tag, minScore, source })
  const data = await gql(`query ($sort: [MediaSort], $search: String, $perPage: Int, ${FILTER_ARGS}) {
      Page(page: $page, perPage: $perPage) { media(type: ANIME, sort: $sort, search: $search, ${FILTER_USE}, isAdult: false) { ${MEDIA} } } }`,
  { sort: sort || (search ? 'SEARCH_MATCH' : 'TRENDING_DESC'), search: search || undefined, perPage: 50, page: page || 1, ...f }, { auth: false, keepFor: 10 * 60 * 1000 })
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
  const data = await gql(`query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA} description(asHtml: false) trailer { id site }
      studios(isMain: true) { nodes { name } } ${loggedIn ? 'mediaListEntry { status progress repeat updatedAt score(format: POINT_10_DECIMAL) }' : ''}
      relations { edges { relationType node { id type format title { userPreferred english } coverImage { large } } } } } }`,
  { id: Number(id) }, { keepFor: 30 * 1000 })
  const m = data.Media
  return {
    ...brief(m),
    description: (m.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim(),
    studios: (m.studios?.nodes || []).map((s) => s.name),
    trailer: m.trailer?.site === 'youtube' && /^[\w-]{11}$/.test((m.trailer.id || '').trim()) ? m.trailer.id.trim() : null, // some ids end in a tab
    list: m.mediaListEntry || null,
    loggedIn,
    related: (m.relations?.edges || [])
      .filter((e) => e.node.type === 'ANIME' && ['PREQUEL', 'SEQUEL', 'SIDE_STORY', 'SPIN_OFF', 'PARENT', 'ALTERNATIVE'].includes(e.relationType))
      .map((e) => ({ id: e.node.id, type: 'anime', relation: e.relationType, name: e.node.title.userPreferred, english: e.node.title.english, poster: e.node.coverImage?.large, format: e.node.format })),
  }
}

// ----- Manga -----

const MANGA = `id title { userPreferred romaji english native } coverImage { extraLarge large color } bannerImage
  chapters volumes status format averageScore genres countryOfOrigin startDate { year } tags { name rank }`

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
    strip: Boolean(m.tags?.some((t) => t.name === 'Long Strip' && t.rank >= 60)), // read top to bottom: a webtoon
  }
}

export async function myMangaList() {
  if (!settings.anilist?.token) return null
  const data = await gql(`query ($u: Int) { MediaListCollection(userId: $u, type: MANGA) {
      lists { entries { status progress score(format: POINT_10_DECIMAL) updatedAt media { ${MANGA} } } } } }`,
  { u: settings.anilist.userId }, { keepFor: 60 * 1000 })
  return data.MediaListCollection.lists.flatMap((l) => l.entries)
    .filter((e) => STATUSES.includes(e.status))
    .map((e) => ({ ...mangaBrief(e.media), list: { status: e.status, progress: e.progress, score: e.score, updated: e.updatedAt } }))
    .sort((a, b) => b.list.updated - a.list.updated)
}

// How far you are in one manga just now, asked each time: { progress, updated }, or null when it isn't on your list.
// waiting: you're looking, so it goes before background work.
export async function mangaProgress(id, waiting) {
  const { token, userId } = settings.anilist || {}
  if (!token) return null
  const { Page } = await request(`query ($id: Int, $u: Int) { Page(perPage: 1) { mediaList(userId: $u, mediaId: $id, type: MANGA) { progress updatedAt } } }`, { id: Number(id), u: userId }, token, false, { fg: waiting })
  const [entry] = Page.mediaList
  return entry ? { progress: entry.progress, updated: entry.updatedAt } : null
}

export async function browseManga(options = {}) {
  if (options.search && (options.page || 1) > 1) return browseMangaOnce(options)
  if (options.search) return searchBoth((search) => browseMangaOnce({ ...options, search }), options.search)
  return browseMangaOnce(options)
}
async function browseMangaOnce({ sort, search, genre, year, format, status, country, tag, minScore, webtoon, page } = {}) {
  const f = filterVars({ genre, year, format, status, country, tag, minScore, webtoon })
  // Webtoons with a theme as well: AniList takes one tag at a time, so it's asked for the theme and the long strips
  // are picked out of what comes back.
  const both = webtoon && tag
  const data = await gql(`query ($sort: [MediaSort], $search: String, $perPage: Int, ${FILTER_ARGS}) {
      Page(page: $page, perPage: $perPage) { media(type: MANGA, sort: $sort, search: $search, ${FILTER_USE}, isAdult: false) { ${MANGA}${both ? ' tags { name rank }' : ''} } } }`,
  { sort: sort || (search ? 'SEARCH_MATCH' : 'TRENDING_DESC'), search: search || undefined, perPage: 50, page: page || 1, ...f }, { auth: false, keepFor: 10 * 60 * 1000 })
  const media = both ? data.Page.media.filter((m) => m.tags?.some((t) => t.name === 'Long Strip' && t.rank >= 60)) : data.Page.media
  return media.map(mangaBrief)
}

// "Because you watched / read": AniList's community recommendations for one title, best first (no adult titles).
export async function recommendationsFor(id, type = 'ANIME') {
  const data = await gql(`query ($id: Int) { Media(id: $id) { recommendations(sort: RATING_DESC, perPage: 25) { nodes { rating
      mediaRecommendation { ${type === 'ANIME' ? MEDIA : MANGA} isAdult } } } } }`, { id: Number(id) }, { auth: false, keepFor: 6 * 3600000 })
  return (data.Media?.recommendations?.nodes || []).filter((n) => n.mediaRecommendation && !n.mediaRecommendation.isAdult && n.rating > 0)
    .map((n) => (type === 'ANIME' ? brief(n.mediaRecommendation) : mangaBrief(n.mediaRecommendation)))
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
      relations { edges { relationType node { id type format title { userPreferred english } coverImage { large } } } } } }`,
  { id: Number(id) }, { keepFor: 30 * 1000 })
  const m = data.Media
  return {
    ...mangaBrief(m),
    description: (m.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim(),
    authors: (m.staff?.nodes || []).map((s) => s.name.full),
    list: m.mediaListEntry || null,
    loggedIn,
    related: (m.relations?.edges || []).filter((e) => ['PREQUEL', 'SEQUEL', 'SIDE_STORY', 'SPIN_OFF', 'ADAPTATION', 'ALTERNATIVE'].includes(e.relationType))
      .map((e) => ({ id: e.node.id, type: e.node.type === 'ANIME' ? 'anime' : 'manga', relation: e.relationType, name: e.node.title.userPreferred, english: e.node.title.english, poster: e.node.coverImage?.large, format: e.node.format })),
  }
}

// ----- Recommended for you -----
// AniList's community recommendations for what's on your list: the ones you scored highest, plus what you watched or
// read most recently, weighted by your score and how many people backed each recommendation. Anything already on your
// list (planning included) is left out.
export async function recommend(type = 'ANIME') {
  if (!settings.anilist?.token) return []
  const list = (type === 'ANIME' ? await myList() : await myMangaList()) || []
  const mine = new Set(list.map((m) => m.id))
  const had = list.filter((m) => ['COMPLETED', 'CURRENT', 'REPEATING'].includes(m.list.status))
  const recent = had.slice(0, 10) // newest first
  const top = had.filter((m) => m.list.score >= 7.5).sort((a, b) => b.list.score - a.list.score).slice(0, 15)
  const seeds = [...new Map([...top, ...recent].map((m) => [m.id, m])).values()].slice(0, 25)
  if (!seeds.length) return []
  const data = await gql(`query ($ids: [Int]) { Page(perPage: 25) { media(id_in: $ids) { id
      recommendations(sort: RATING_DESC, perPage: 15) { nodes { rating mediaRecommendation { ${type === 'ANIME' ? MEDIA : MANGA} isAdult } } } } } }`,
  { ids: seeds.map((m) => m.id) }, { auth: false, keepFor: 6 * 3600000 })
  const weight = new Map(seeds.map((m) => [m.id, (m.list.score ? m.list.score / 10 : 0.6) + (recent.includes(m) ? 0.3 : 0)]))
  const tally = new Map()
  for (const seed of data.Page.media) {
    for (const n of seed.recommendations?.nodes || []) {
      const r = n.mediaRecommendation
      if (!r || r.isAdult || mine.has(r.id) || n.rating <= 0) continue
      const t = tally.get(r.id) || { media: r, score: 0 }
      t.score += (weight.get(seed.id) || 0.5) * Math.log2(2 + n.rating)
      tally.set(r.id, t)
    }
  }
  return [...tally.values()].sort((a, b) => b.score - a.score).slice(0, 50).map((t) => (type === 'ANIME' ? brief(t.media) : mangaBrief(t.media)))
}
