// Cinemeta for finding movies and shows, Torrentio for the streams.
import { loadFile, saveFile, settings } from './store.js'
import { bestGuess, wholeLikeness } from './lenient.js'
const CINEMETA = 'https://v3-cinemeta.strem.io'
// Leave out camera recordings and screeners; Torrentio's own order (best quality, then most seeders) is kept.
const TORRENTIO = 'https://torrentio.strem.fun/qualityfilter=scr,cam,unknown'

const cache = new Map()
// Logos go through Kotatsu, which picks the English one (metahub's is sometimes French or German).
const logoOf = (meta) => {
  const id = meta.imdb_id || meta.id || ''
  return meta.logo && /^tt\d+$/.test(id) ? `/api/logo/${id}?type=${meta.type === 'series' ? 'series' : 'movie'}` : meta.logo || null
}
// Cinemeta's answers (lists and title details) saved on disk: shown at once next time, refreshed in the background.
const saved = loadFile('cinemeta-last.json', {})
let saveLater = null
function keep(url, value) {
  saved[url] = { at: Date.now(), value }
  const urls = Object.keys(saved)
  if (urls.length > 400) for (const u of urls.sort((a, b) => saved[a].at - saved[b].at).slice(0, urls.length - 400)) delete saved[u]
  clearTimeout(saveLater)
  saveLater = setTimeout(() => { try { saveFile('cinemeta-last.json', saved) } catch { /* next time */ } }, 2000)
}
const refreshing = new Set()
async function getSaved(url, keepFor = 10 * 60 * 1000) {
  const old = saved[url]
  if (!old) {
    const value = await getJson(url, keepFor)
    keep(url, value)
    return value
  }
  if (Date.now() - old.at > keepFor && !refreshing.has(url)) {
    refreshing.add(url)
    getJson(url, 0).then((value) => keep(url, value)).catch(() => {}).finally(() => refreshing.delete(url))
  }
  return old.value
}
const LANGUAGE_OF = {
  GB: 'English', US: 'English', JP: 'Japanese', RU: 'Russian', UA: 'Ukrainian', ES: 'Spanish', MX: 'Spanish (Latin America)',
  FR: 'French', DE: 'German', IT: 'Italian', PT: 'Portuguese', BR: 'Portuguese (Brazil)', KR: 'Korean', CN: 'Chinese', TW: 'Chinese',
  IN: 'Hindi', NL: 'Dutch', PL: 'Polish', TR: 'Turkish', SE: 'Swedish', DK: 'Danish', NO: 'Norwegian', FI: 'Finnish', GR: 'Greek',
  CZ: 'Czech', HU: 'Hungarian', RO: 'Romanian', TH: 'Thai', VN: 'Vietnamese', ID: 'Indonesian', IL: 'Hebrew', SA: 'Arabic',
}

async function getJson(url, keepFor = 10 * 60 * 1000) {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < keepFor) return hit.value
  const response = await fetch(url, { headers: { 'User-Agent': 'Kotatsu' }, signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`)
  const value = await response.json()
  cache.set(url, { at: Date.now(), value })
  return value
}

const TYPES = new Set(['movie', 'series'])

// Popular movies or shows, or a search. Filters (genre, year, order) work with or without words: Cinemeta lists by
// genre or by year, so the other filter is applied to that list (a few pages of it, so there's plenty left).
// Names that are (almost exactly) the words typed first, in their own order; the rest keep theirs.
const exactFirst = (list, words) => { const hit = (m) => wholeLikeness(words, m.name) >= 0.97; return [...list.filter(hit), ...list.filter((m) => !hit(m))] }

export async function catalog(type, { search, genre, year, sort, loose = true, page = 1 } = {}) {
  if (!TYPES.has(type)) throw new Error('Unknown type')
  year = /^(19|20)\d\d$/.test(year || '') ? String(year) : ''
  const list = sort === 'rating' && !search && !year ? 'imdbRating' : 'top'
  // page: more of the same list (the results that keep loading as you scroll). A search has only the one page.
  if (search && page > 1) return []
  const from = (page - 1) * (year ? 200 : 150)
  const skips = (n) => Array.from({ length: n }, (_, i) => from + i * 50)
  let pages
  if (search) pages = [`/${list}/search=${encodeURIComponent(search)}`]
  else if (year) pages = skips(4).map((skip) => `/year/genre=${year}${skip ? `&skip=${skip}` : ''}`)
  else if (genre) pages = skips(3).map((skip) => `/${list}/genre=${encodeURIComponent(genre)}${skip ? `&skip=${skip}` : ''}`)
  else pages = skips(3).map((skip) => `/${list}${skip ? `/skip=${skip}` : ''}`) // ~150, so plenty are left after seen ones
  const found = (await Promise.all(pages.map((p) => getSaved(`${CINEMETA}/catalog/${type}${p}.json`).catch(() => ({ metas: [] })))))
    .flatMap((d) => (d.metas || []).map(brief))
  const seen = new Set()
  let out = found.filter((m) => !seen.has(m.id) && seen.add(m.id))
  // Cinemeta's search results come without genres, and a genre picked with words typed used to leave nothing ("breath"
  // with Drama: no Last Breath). Each one's genres come from its details (saved, so only the first time costs anything).
  if (genre && search) {
    out = await Promise.all(out.slice(0, 30).map(async (m) => {
      if (m.genres.length || !/^tt\d+$/.test(m.id)) return m
      const full = await Promise.race([meta(m.type || type, m.id).catch(() => null), new Promise((r) => setTimeout(r, 3000))])
      return full?.genres?.length ? { ...m, genres: full.genres } : m
    }))
  }
  if (genre && (search || year)) out = out.filter((m) => m.genres.includes(genre))
  if (year) out = out.filter((m) => String(m.year).startsWith(year))
  if (sort === 'rating') out.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0))
  if (sort === 'newest') out.sort((a, b) => String(b.year).localeCompare(String(a.year)))
  if (search && loose) {
    // A misspelling (nothing named like the words typed): the closest well-known title from the shorter words is searched
    // as well, and its results come first ("the godfater" finds The Godfather, "interstelar" Interstellar). lenient.js.
    if (out.length < 3 || !out.slice(0, 8).some((m) => wholeLikeness(search, m.name) >= 0.9)) {
      const guess = await bestGuess((words) => catalog(type, { search: words, genre, year, sort, loose: false }), search, (m) => m.name)
      if (guess) {
        const fixed = exactFirst(await catalog(type, { search: guess, genre, year, sort, loose: false }), guess)
        const had = new Set(fixed.map((m) => m.id))
        out = [...fixed, ...out.filter((m) => !had.has(m.id))]
      }
    }
    // A title named exactly what you typed goes first (Cinemeta can put The Godfather Part II above The Godfather).
    if (!sort) out = exactFirst(out, search)
  }
  return out
}

function brief(meta) {
  return {
    id: meta.imdb_id || meta.id,
    type: meta.type,
    name: meta.name,
    year: meta.releaseInfo || meta.year || '',
    poster: meta.poster || null,
    background: meta.background || null,
    logo: logoOf(meta),
    rating: meta.imdbRating || '',
    description: meta.description || '',
    genres: meta.genres || meta.genre || [],
  }
}

// Cinemeta's search results come without IMDb ratings: these are filled in from each title's details (saved, so only the
// first time costs anything; a title that takes over 2.5 s keeps no rating). Used for "Top rated" after a search.
export async function withRatings(list, max = 40) {
  return Promise.all(list.map(async (m, i) => {
    if (m.rating || i >= max || !/^tt\d+$/.test(m.id)) return m
    const full = await Promise.race([meta(m.type, m.id).catch(() => null), new Promise((r) => setTimeout(r, 2500))])
    return full?.rating ? { ...m, rating: full.rating } : m
  }))
}
export async function meta(type, id, { fresh = false } = {}) {
  if (!TYPES.has(type) || !/^tt\d+$/.test(id)) throw new Error('Unknown title')
  const url = `${CINEMETA}/meta/${type}/${id}.json`
  if (fresh) keep(url, await getJson(url, 0))
  const { meta: m } = await getSaved(url, 6 * 3600 * 1000)
  if (!m) throw new Error('Title not found')
  const episodes = (m.videos || [])
    .filter((v) => v.season > 0)
    .map((v) => ({
      id: v.id,
      season: v.season,
      episode: v.episode ?? v.number,
      name: v.name || v.title || `Episode ${v.episode ?? v.number}`,
      overview: v.overview || v.description || '',
      thumbnail: v.thumbnail || null,
      released: v.released || v.firstAired || null,
    }))
    .sort((a, b) => a.season - b.season || a.episode - b.episode)
  return {
    ...brief(m),
    logo: logoOf(m),
    description: m.description || '',
    runtime: m.runtime || '',
    genres: m.genres || m.genre || [],
    cast: (m.cast || []).slice(0, 6),
    director: [].concat(m.director || []),
    rating: m.imdbRating || '',
    country: m.country || '',
    // A YouTube trailer, when Cinemeta knows one.
    trailer: [...(m.trailers || []).map((t) => t.source), ...(m.trailerStreams || []).map((t) => t.ytId)].map((y) => String(y || '').trim()).find((y) => /^[\w-]{11}$/.test(y || '')) || null,
    episodes,
  }
}

// A picture for an episode Cinemeta's picture server has none for (new shows: Harry Potter's first week, 2026-12-25):
// TVmaze's, which is free and needs no key, else the show's own artwork. One look per show an hour, however many
// episodes ask; the last answer is saved on disk.
const TVMAZE = 'https://api.tvmaze.com'
const stillsOf = new Map() // imdb -> { at, list: Promise of TVmaze's episodes }
function tvmazeEpisodes(imdb) {
  const hit = stillsOf.get(imdb)
  if (hit && Date.now() - hit.at < 3600 * 1000) return hit.list
  const list = getSaved(`${TVMAZE}/lookup/shows?imdb=${imdb}`, 30 * 24 * 3600 * 1000)
    .then((show) => getSaved(`${TVMAZE}/shows/${Number(show.id)}/episodes`, 3600 * 1000)).catch(() => [])
  stillsOf.set(imdb, { at: Date.now(), list })
  return list
}
export async function still(imdb, season, episode) {
  const list = await Promise.race([tvmazeEpisodes(imdb), new Promise((r) => setTimeout(() => r([]), 4000))])
  const url = list.find((e) => e.season === season && e.number === episode)?.image?.original
  // The 400-pixel-wide copy: the originals are several MB each.
  if (/^https:\/\/static\.tvmaze\.com\//.test(url || '')) return url.replace('/original_untouched/', '/large_landscape/')
  return `https://images.metahub.space/background/medium/${imdb}/img`
}

// Turns Torrentio's text into something the page can show: quality, size, seeders, where it's from.
export async function streams(type, id) {
  if (!TYPES.has(type) || !/^(tt\d+(:\d+:\d+)?|kitsu:\d+:\d+)$/.test(id)) throw new Error('Unknown title')
  const data = await getJson(`${TORRENTIO}/stream/${type}/${id}.json`, 5 * 60 * 1000)
  return (data.streams || [])
    .filter((s) => s.infoHash)
    .map((s) => {
      const lines = (s.title || '').split('\n')
      const info = lines.find((l) => l.includes('👤')) || ''
      const seeders = Number((info.match(/👤\s*(\d+)/) || [])[1] || 0)
      const size = (info.match(/💾\s*([\d.]+\s*[KMGT]B)/) || [])[1] || ''
      const source = (info.match(/⚙️\s*(.+)$/) || [])[1] || ''
      const quality = (s.name || '').split('\n')[1] || ''
      const release = lines[0] || s.behaviorHints?.filename || ''
      // Torrentio puts the languages as flags on the last line. Windows can't draw flags, so they become names.
      const flags = [...new Set([...lines.filter((l) => !l.includes('👤')).join(' ').matchAll(/([\u{1F1E6}-\u{1F1FF}]{2})/gu)]
        .map(([pair]) => [...pair].map((c) => String.fromCharCode(c.codePointAt(0) - 0x1F1E6 + 65)).join(''))
        .map((code) => LANGUAGE_OF[code] || code))].join(' · ')
      const tags = [...new Set((quality + ' ' + release).match(/\b(HDR10\+?|HDR|DV|Dolby ?Vision|x265|HEVC|x264|AV1|10bit|REMUX|WEB-?DL|WEBRip|BluRay|BDRip|DDP?5\.1|Atmos|Dual[ .-]?Audio|Multi)\b/gi) || [])]
        .map((t) => t.replace(/-/g, ' ').replace(/\.(?!\d)/g, ' ')).slice(0, 5)
      return {
        infoHash: s.infoHash.toLowerCase(),
        fileIdx: s.fileIdx ?? null,
        filename: s.behaviorHints?.filename || '',
        release,
        quality,
        seeders,
        size,
        source: source.trim(),
        flags,
        tags,
        trackers: (s.sources || []).filter((x) => x.startsWith('tracker:')).map((x) => x.slice(8)),
      }
    })
}

// Scores: both Rotten Tomatoes numbers (critics' Tomatometer and the audience Popcornmeter) read from Rotten Tomatoes'
// own page, and Metacritic from OMDb (free key from omdbapi.com). Each part works without the other.
const BROWSER = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' }
// Rotten Tomatoes scores, saved on disk (sorting a list by them needs every title's): a week, or two days for a title
// Rotten Tomatoes didn't have.
const rtSaved = loadFile('rotten-tomatoes.json', {})
let rtSaveLater = null
const rtCache = {
  get: (key) => rtSaved[key],
  set: (key, entry) => {
    rtSaved[key] = entry
    clearTimeout(rtSaveLater)
    rtSaveLater = setTimeout(() => { try { saveFile('rotten-tomatoes.json', rtSaved) } catch { /* next time */ } }, 3000)
  },
}
const rtFresh = (hit) => hit && Date.now() - hit.at < (hit.value?.critics || hit.value?.audience ? 7 : 2) * 86400000

async function getText(url) {
  const response = await fetch(url, { headers: BROWSER, redirect: 'follow', signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error(`rottentomatoes.com answered ${response.status}`)
  return response.text()
}

const plain = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')

async function rottenTomatoes(name, year, type) {
  const cacheKey = [name, year, type].join('|')
  const hit = rtCache.get(cacheKey)
  if (rtFresh(hit)) return hit.value
  const html = await getText(`https://www.rottentomatoes.com/search?search=${encodeURIComponent(name)}`)
  const kind = type === 'series' ? '/tv/' : '/m/'
  const rows = html.split('<search-page-media-row').slice(1).map((r) => ({
    url: (r.match(/href="(https:\/\/www\.rottentomatoes\.com\/(?:m|tv)\/[^"]+)"/) || [])[1],
    title: (r.match(/alt="([^"]*)"/) || [])[1],
    year: Number((r.match(/release-?year="(\d+)"/) || r.match(/start-?year="(\d+)"/) || [])[1]) || null,
  })).filter((r) => r.url?.includes(kind))
  const want = plain(name)
  const y = Number(String(year || '').slice(0, 4)) || null
  // Same title, and the year within one (release dates differ by country).
  const found = rows.find((r) => plain(r.title) === want && (!y || !r.year || Math.abs(r.year - y) <= 1))
  let value = { url: `https://www.rottentomatoes.com/search?search=${encodeURIComponent(name)}` , critics: null, audience: null }
  if (found) {
    const page = await getText(found.url)
    const score = (field) => {
      const m = page.match(new RegExp(`"${field}":\\{[^}]*?"scorePercent":"(\\d+%)"`))
      return m ? m[1] : null
    }
    value = { url: found.url, critics: score('criticsScore'), audience: score('audienceScore') }
  }
  rtCache.set(cacheKey, { at: Date.now(), value })
  return value
}

// Ordering by Rotten Tomatoes (critics' Tomatometer or the audience's Popcornmeter): each title's score is looked up
// (a few at a time, for up to `wait` ms; the rest carry on in the background and count next time). Titles with a score
// come first, best first; the others follow in IMDb rating order.
const rtKey = (m) => [m.name, String(m.year || '').slice(0, 4), m.type].join('|')
const percent = (v) => (v ? Number(String(v).replace('%', '')) : null)
const rtLine = []
let rtBusy = 0
function rtWork() {
  while (rtBusy < 3 && rtLine.length) {
    const m = rtLine.shift()
    if (rtFresh(rtCache.get(rtKey(m)))) continue
    rtBusy++
    rottenTomatoes(m.name, String(m.year || '').slice(0, 4), m.type).catch(() => {}).finally(() => { rtBusy--; rtWork() })
  }
}
export async function byRottenTomatoes(list, which, { max = 80, wait = 12000 } = {}) {
  const field = which === 'audience' ? 'audience' : 'critics'
  const want = list.slice(0, max).filter((m) => m.name && !rtFresh(rtCache.get(rtKey(m))))
  if (want.length) {
    const ids = new Set(want.map(rtKey))
    rtLine.splice(0, rtLine.length, ...want, ...rtLine.filter((m) => !ids.has(rtKey(m))))
    rtWork()
    const until = Date.now() + wait
    while (Date.now() < until && want.some((m) => !rtFresh(rtCache.get(rtKey(m))))) await new Promise((r) => setTimeout(r, 300))
  }
  const scored = list.map((m) => {
    const v = rtCache.get(rtKey(m))?.value
    return { ...m, rtCritics: percent(v?.critics), rtAudience: percent(v?.audience) }
  })
  const of = (m) => (field === 'audience' ? m.rtAudience : m.rtCritics)
  return scored.sort((a, b) => (of(b) ?? -1) - (of(a) ?? -1) || (Number(b.rating) || 0) - (Number(a.rating) || 0))
}

export async function ratings(id, key, { name, year, type } = {}) {
  const [rt, omdb] = await Promise.all([
    name ? rottenTomatoes(name, year, type).catch(() => rottenTomatoes(name, year, type)).catch(() => null) : null,
    key && /^tt\d+$/.test(id || '') ? getJson(`https://www.omdbapi.com/?i=${id}&apikey=${encodeURIComponent(key)}`, 24 * 3600 * 1000).catch(() => null) : null,
  ])
  const omdbRt = (omdb?.Ratings || []).find((r) => r.Source === 'Rotten Tomatoes')?.Value || null
  return {
    rottenTomatoes: rt?.critics || omdbRt,
    audience: rt?.audience || null,
    rottenTomatoesUrl: rt?.url || null,
    metacritic: omdb?.Metascore && omdb.Metascore !== 'N/A' ? omdb.Metascore : null,
  }
}

// The stream Play uses without asking: 1080p with plenty of seeders, avoiding huge 4K/HDR files that may not play smoothly.
export function bestStream(list, options = {}) {
  return rankStreams(list, options)[0] || null
}

// All sources, best first on paper (Torrentio's seeder counts can be out of date; server.js checks the top few live).
// Which source Play picks, following the quality chosen in Settings: 1080p (the default), 4K, 720p, or the smallest file.
// Plenty of people sharing it always counts, and ones almost nobody shares are avoided.
const gigabytes = (size) => {
  const m = /([\d.]+)\s*([KMGT])B/i.exec(size || '')
  if (!m) return null
  return Number(m[1]) * { K: 1e-6, M: 1e-3, G: 1, T: 1000 }[m[2].toUpperCase()]
}
// options.english: you chose English audio for this show, so dubbed (or dual-audio) releases come first.
export const DUBBED = /\bdub(bed|s)?\b|english[ ._-]?(audio|dub)|\beng[ ._-]?dub|dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b/i
// Releases in another language only (a Spanish or Italian dub, say), or a copy filmed in a cinema.
const OTHER_LANGUAGE = /\b(castellano|latino|espa[ñn]ol|spanish|truefrench|vff|vf2|vfq|french|ita|italian|german|deutsch|russian|hindi|tamil|telugu|dublado|portugu[eê]s|turkish|polish|czech)\b/i
// Names the original audio. (SWESUB, NLSUB: original audio with local subtitles. German "DL": German and English.)
const HAS_ORIGINAL = /\b(eng|english|multi|dual|vo|vost\w*|original|jpn?|japanese|(swe|nor|nl|dk|dan|fin)[ ._-]?subs?)\b|\ben(?=[\/,+&-])|ingl[eé]s|(?<!web[ ._-]?)\bdl\b/i
const CAM = /\b(cam|hdcam|camrip|ts|hdts|telesync|tc|telecine|scr|screener|dvdscr)\b/i
export function otherLanguageOnly(s) {
  // A release naming the original audio, or several tracks (MULTi, DUAL), has it even when its flag shows one country.
  const text = `${s.release || ''} ${s.filename || ''}`
  if (HAS_ORIGINAL.test(text)) return false
  if (s.flags) return !/English|Japanese|Multi/i.test(s.flags)
  return OTHER_LANGUAGE.test(text)
}
// A source Kotatsu should never land on by itself (you can still choose one from the list).
export function badSource(s) {
  if (otherLanguageOnly(s)) return true
  if (CAM.test(`${s.quality || ''} ${s.release || ''}`)) return true
  const q = `${s.quality || ''} ${s.release || ''}`.toLowerCase()
  const sharp = /4k|2160|1080|720/.test(q)
  return (settings.quality || '1080') !== 'small' && !sharp
}

// The language a country's own films and shows are made in (as Torrentio's flags name it), to tell a dub from the original.
const ORIGINAL_OF = [[/korea/i, 'Korean'], [/japan/i, 'Japanese'], [/china|taiwan|hong kong/i, 'Chinese'], [/france|belgium/i, 'French'],
  [/spain|mexico|argentina|colombia/i, 'Spanish'], [/germany|austria/i, 'German'], [/italy/i, 'Italian'], [/brazil|portugal/i, 'Portuguese'],
  [/india/i, 'Hindi'], [/russia/i, 'Russian'], [/turkey/i, 'Turkish'], [/poland/i, 'Polish'], [/denmark/i, 'Danish'], [/sweden/i, 'Swedish'],
  [/norway/i, 'Norwegian'], [/thailand/i, 'Thai'], [/netherlands/i, 'Dutch']]
export const originalOf = (country) => ORIGINAL_OF.find(([re]) => re.test(country || ''))?.[1] || null
// A dub release: its flags name only other languages (no English, no "Multi Audio", not the title's own language).
// Bloodhounds once downloaded as "Cães de Caça ... DUAL": Brazilian Portuguese plus Korean, and DUAL made it win.
export function foreignDub(s, country) {
  const flags = String(s.flags || '').split(' · ').filter(Boolean)
  if (!flags.length || flags.some((f) => /English|Multi/i.test(f))) return false
  const own = originalOf(country)
  return !(own && flags.some((f) => f.startsWith(own)))
}

// A local release with the original audio plus another language, and no English: Brazilian "DUAL" (Portuguese and
// Korean), Spanish and Japanese, and so on. The subtitles are usually only in that other language too, so it isn't what
// you want, even though it has the original audio (Hope's "O Primeiro Impacto ... DUAL" was the best pick over AMZN and YTS).
export function localDual(s, country) {
  const flags = String(s.flags || '').split(' · ').filter(Boolean)
  const text = `${s.release || ''} ${s.filename || ''}`
  if (flags.some((f) => /English|Multi/i.test(f)) || /\b(eng|english|multi)\b|(?<!web[ ._-]?)\bdl\b/i.test(text)) return false // German "DL": German and English
  const own = originalOf(country)
  const others = flags.filter((f) => !(own && f.startsWith(own)) && !/Japanese/i.test(f))
  return others.length > 0 || OTHER_LANGUAGE.test(text)
}

export function localFirst(s, country) {
  const own = originalOf(country)
  if (own === 'Russian') return false
  return /[Ѐ-ӿ]/.test(s.release || '') || /\bdub\s*\+\s*original\b/i.test(`${s.release || ''} ${s.filename || ''}`)
}

export function rankStreams(list, options = {}) {
  // (Past 200 seeders the points stop growing, so level ones go by who has more.)
  return [...list].sort((a, b) => scoreStream(b, options) - scoreStream(a, options) || b.seeders - a.seeders)
}

// Which of the top few sources Play takes: the best one on paper, unless it has been tried for 15 seconds and almost
// nobody connected while another about as good has plenty. Before those 15 seconds the numbers only say who answered
// first: The Woman King's 10-seeder copy (3 connected) beat the 68-seeder one (0 so far), 2026-12-25.
// live(infoHash) -> { ready, peers, since } or null.
export function pickLive(ranked, live, options = {}, at = Date.now()) {
  const first = ranked[0] || null
  const now = first && live(first.infoHash)
  if (!now?.since || at - now.since < 15000 || now.peers > 2) return first
  const floor = scoreStream(first, options) - 150
  let choice = first
  let most = Math.max(4, now.peers * 3)
  for (const s of ranked.slice(1)) {
    if (badSource(s) || scoreStream(s, options) < floor) continue
    const other = live(s.infoHash)
    if (other?.ready && other.peers > most) {
      most = other.peers
      choice = s
    }
  }
  return choice
}

// An ordinary episode (episode: true, for shows, not films or anime): at the quality wanted, a much smaller copy is
// worth up to 120 seeders' worth of points, as long as plenty share it. Harry Potter S1E2 took a 4 GB copy with 637
// seeders over an 887 MB one with 184 (user asked, 2026-12-25). All of it at 1 GB or less, none from 4 GB.
const HEALTHY = 50
function smallerBonus(s) {
  const gb = gigabytes(s.size)
  if (gb === null || s.seeders < HEALTHY) return 0
  return Math.round(Math.min(120, Math.max(0, (4 - gb) * 40)))
}

export function scoreStream(s, { english = false, country = '', episode = false } = {}) {
  const want = settings.quality || '1080'
  const q = s.quality.toLowerCase()
  const is4k = q.includes('4k') || q.includes('2160')
  let points = Math.min(s.seeders, 200)
  if (want === '4k') {
    if (is4k) points += 350
    else if (q.includes('1080')) points += 300
    else if (q.includes('720')) points += 100
  } else if (want === '720') {
    if (q.includes('720')) points += 300
    else if (q.includes('1080')) points += 200
    else if (is4k) points += 20
  } else if (want === 'small') {
    const gb = gigabytes(s.size)
    if (!q.includes('480') && !/\b(360|240)p\b/.test(q)) points += 150
    if (gb !== null) points += Math.max(0, 300 - gb * 60)
  } else {
    if (q.includes('1080')) points += 300
    else if (q.includes('720')) points += 150
    else if (is4k) points += 60
  }
  if (episode && ((want === '1080' && q.includes('1080')) || (want === '720' && q.includes('720')))) points += smallerBonus(s)
  if (want !== '4k' && /hdr|dolby ?vision|\bdv\b/i.test(q + s.release)) points -= 100
  if (s.seeders < 3) points -= 500
  // Another language only (marked by flags or named in the release), or filmed in a cinema: always last.
  if (otherLanguageOnly(s) || CAM.test(`${s.quality || ''} ${s.release || ''}`)) points -= 1000
  // So you can choose in the player: both English and Japanese audio, and more than one language of subtitles.
  // (Raws, with no subtitles at all, come last among the rest.)
  const text = `${s.release || ''} ${s.filename || ''}`
  const dub = foreignDub(s, country)
  const local = !dub && localDual(s, country)
  if (dub) points -= 400
  if (local) points -= 300
  // Made in English (an American or British film): every copy has English, so naming it earns nothing, and a second
  // track ("DUAL", English · Portuguese) is a dub made for another country, not a choice you'd want. Captain Phillips'
  // Brazilian "DUAL" with 52 seeders beat YIFY's with 120 of the same quality (user asked, 2026-12-16).
  const madeInEnglish = /United States|United Kingdom|Canada|Australia|Ireland|New Zealand/i.test(country) && !english
  const otherTrack = String(s.flags || '').split(' · ').some((f) => f && !/English|Multi/i.test(f))
  if (madeInEnglish) { if (otherTrack || OTHER_LANGUAGE.test(text)) points -= 60 }
  else if (local) { /* counted above */ }
  else if (/English/i.test(s.flags || '') && !localFirst(s, country)) points += 40 // English audio or subtitles named
  // A release made for another country first (a Russian name, a Russian dub as the first track, "Dub + Original"):
  // English is in there, but it isn't what plays or shows by default.
  if (!dub && !local && localFirst(s, country)) points -= 80
  if (!madeInEnglish && !dub && !local && /dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b|jpn?[ ._+&/-]*eng|eng[ ._+&/-]*jpn?|japanese[ ._+&/-]*english|english[ ._+&/-]*japanese/i.test(text) || (/English/i.test(s.flags || '') && /Japanese/i.test(s.flags || ''))) points += 120
  if (/multi[ ._-]?subs?|multiple[ ._-]subtitle|jpn?[ ._-]?subs?|japanese[ ._-]subs?/i.test(text)) points += 60
  if (/(?<!erai-)\braws?\b/i.test(text) && !/sub/i.test(text)) points -= 150
  if (english) points += DUBBED.test(text) ? 400 : -200
  // The phone app: videos this phone can't decode go to the back (it says which it can, see settings.deviceCodecs).
  const can = settings.deviceCodecs
  if (can) {
    const hevc = /\b(x265|h\.?265|hevc)\b/i.test(text)
    const tenBit = /10[ ._-]?bits?|hi10|main ?10/i.test(text) || (hevc && /\b(bd|bluray|bdrip)\b/i.test(text))
    if (hevc && !can.hevc) points -= 600
    else if (hevc && !can.hevc10) points -= tenBit ? 600 : 400 // many HEVC releases are 10-bit without saying so
    if (/\bav1\b/i.test(text) && !can.av1) points -= 600
    if (tenBit && !hevc && !/\bav1\b/i.test(text) && !can.avc10) points -= 300 // 10-bit H.264 (Hi10P): rarely decoded in hardware
  }
  return points
}
