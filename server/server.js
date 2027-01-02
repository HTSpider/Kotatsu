// Kotatsu's local server. The window loads its page from here and asks it for everything else.
// Only this PC can reach it, and only through 127.0.0.1. (A phone you've linked in Settings comes in through
// phone.js, which checks it first.)
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { app, shell } from 'electron'
import * as media from './media.js'
import * as torrents from './torrents.js'
import * as player from './player.js'
import * as miner from './miner.js'
import * as words from './words.js'
import * as mangawords from './mangawords.js'
import * as grammar from './grammar.js'
import * as goal from './goal.js'
import * as wordcheck from './wordcheck.js'
import * as wordlists from './wordlists.js'
import { textOf, isVolume, partOf } from './mangatext.js'
import { chapterPages, usesVolumes, readableChapters } from './chapterpages.js'
import * as anilist from './anilist.js'
import * as anime from './anime.js'
import * as manga from './manga.js'
import * as raws from './raws.js'
import * as novels from './novels.js'
import * as webnovels from './webnovels.js'
import * as rawsplit from './rawsplit.js'
import * as local from './local.js'
import * as news from './news.js'
import * as discord from './discord.js'
import * as cache from './cache.js'
import * as jimaku from './jimaku.js'
import * as introdetect from './introdetect.js'
import * as filler from './filler.js'
import * as discover from './discover.js'
import * as animeids from './animeids.js'
import * as phone from './phone.js'
import * as pcsync from './pcsync.js'
import * as cloud from './cloud.js'
import * as seen from './seen.js'
import * as planning from './planning.js'
import * as history from './history.js'
import * as recs from './recs.js'
import * as remote from './remote.js'
import * as trakt from './trakt.js'
import { withSources, standAside, without, heard } from './available.js'
import * as updates from './updates.js'
import { mergeProgress, gone as progressGone, forget as forgetProgress } from './progress-merge.js'
import { note } from './log.js'
import * as subsync from './subsync.js'
import { settings, saveSettings, progress, saveProgress, loadFile, saveFile } from './store.js'
import { episodeInPack, animeEpisodeInPack } from './packs.js'
import crypto from 'node:crypto'
import { unzipSync } from 'fflate'

const RENDERER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'renderer')
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }

let server = null
let port = 0
const probes = new Map() // key -> Promise of the file's tracks

const routes = []
const route = (method, pattern, handler) => routes.push({ method, pattern, handler })
// A local add-on, if there is one (kept out of the public code), can add its own routes. Kotatsu works the same without it.
let extras = {}
remote.addRoutes({ route, send, readBody })
import('./private.js').then((m) => { extras = m.addRoutes?.({ route, send, readBody, openWeb }) || {} }).catch(() => {})

// English titles (Settings): anything with an English name (AniList titles) is sent with it as its name, saved lists
// and Continue watching included. The other names stay alongside, so searching by them still works.
function englishNames(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return value
  if (Array.isArray(value)) return value.map((v) => englishNames(v, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = v && typeof v === 'object' ? englishNames(v, depth + 1) : v
  if (typeof out.english === 'string' && out.english.trim() && typeof out.name === 'string') { out.originalName = out.name; out.name = out.english.trim() }
  return out
}
function send(res, status, body) {
  const data = JSON.stringify(settings.englishTitles ? englishNames(body) : body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(data)
}

// Whether a request came from Kotatsu's own page (a website can post to this address too, if it guesses the port).
const ownPage = (req) => !req.fromPhone && (!req.headers.origin || req.headers.origin === `http://127.0.0.1:${port}`)
async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    return {}
  }
}

// Videos played from a web address rather than a torrent (opened by an add-on with openWeb). Kept only while open.
const webJobs = new Map()
function openWeb({ url, headers = {}, hls = false, title = '', meta = {} }) {
  // https, or Kotatsu's own address (an add-on passing a stream on itself)
  if (!/^https:\/\/|^http:\/\/127\.0\.0\.1:\d+\//.test(String(url))) throw new Error('Only https addresses can be played.')
  const key = `web-${crypto.randomBytes(8).toString('hex')}`
  webJobs.set(key, { key, web: true, url, headers, hls, title, meta, size: 1, done: false, mode: 'stream', ready: Promise.resolve() })
  return key
}

function job(key) {
  const found = torrents.get(key) || webJobs.get(key)
  if (!found) throw Object.assign(new Error('That video is no longer open.'), { status: 404 })
  return found
}

// Ready, with its size known. Right after Next episode closes the last one (same torrent pack), a video can count as
// ready a moment before its size arrives; asking for it then failed with "Server returned 4XX".
async function readyToRead(found) {
  await found.ready
  for (let waited = 0; !found.size && waited < 10000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
  return found
}

// ffmpeg reads finished files straight from disk, and torrents through /raw.
function inputFor(found) {
  if (found.web) return { url: found.url, headers: found.headers, hls: found.hls }
  return found.done && found.filePath && fs.existsSync(found.filePath) ? found.filePath : `http://127.0.0.1:${port}/raw/${found.key}`
}

// Subtitle files beside a video on this PC: ones named like the video, or every one if it's the only video in its folder.
const SUB_FILE = /\.(srt|ass|ssa|vtt)$/i
function sidecarSubs(found) {
  if (!found.done || !found.filePath || !fs.existsSync(found.filePath)) return []
  const folder = path.dirname(found.filePath)
  const base = path.basename(found.filePath).replace(/\.[^.]+$/, '').toLowerCase()
  let names = []
  try {
    names = fs.readdirSync(folder)
  } catch {
    return []
  }
  const onlyVideo = names.filter((n) => /\.(mkv|mp4|avi|m4v|mov|webm)$/i.test(n)).length === 1
  const subFolders = names.filter((n) => /^subs?$|^subtitles?$/i.test(n)).flatMap((d) => {
    try { return fs.readdirSync(path.join(folder, d)).map((n) => path.join(d, n)) } catch { return [] }
  })
  return [...names, ...subFolders]
    .filter((n) => SUB_FILE.test(n) && (onlyVideo || path.basename(n).toLowerCase().startsWith(base)))
    .map((n, i) => {
      const name = path.basename(n)
      let language = /(^|[._\-\s\[(])(ja|jp|jpn|japanese)([._\-\s\])]|$)|日本語/i.test(name) ? 'jpn'
        : /(^|[._\-\s\[(])(en|eng|english)([._\-\s\])]|$)/i.test(name) ? 'eng' : ''
      // No language in the name (YIFY's "Movie.1080p.srt"): Japanese if there's Japanese in it, else English.
      if (!language) {
        try {
          const fd = fs.openSync(path.join(folder, n), 'r')
          const head = Buffer.alloc(16384)
          const read = fs.readSync(fd, head, 0, head.length, 0)
          fs.closeSync(fd)
          language = /[぀-ヿ一-鿿]{3}/.test(head.subarray(0, read).toString('utf8')) ? 'jpn' : 'eng'
        } catch { /* unreadable: leave it out */ }
      }
      return { n: 1000 + i, codec: /\.(ass|ssa)$/i.test(name) ? 'ass' : 'subrip', language, title: name, forced: /forced/i.test(name), file: path.join(folder, n) }
    })
}

// What the log calls a video (private ones are never named in it).
const logName = (found) => (found.meta?.private ? 'a video' : found.title || found.key)

function probeFor(found) {
  if (!probes.has(found.key)) {
    const t0 = Date.now()
    found.playingSince = t0
    const promise = readyToRead(found).then(() => {
      note(`${logName(found)}: torrent ready after ${Date.now() - t0}ms`)
      return player.probe(inputFor(found))
    }).then((info) => {
      note(`${logName(found)}: video details read after ${Date.now() - t0}ms`)
      return info
    })
    promise.catch(() => probes.delete(found.key))
    probes.set(found.key, promise)
  }
  return probes.get(found.key)
}

// Runs fn over items a few at a time (Torrentio is slow to answer when asked for everything at once). Keeps the order.
async function inTurns(items, size, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }))
  return out
}

// ----- Picking a source automatically -----
// Torrentio's seeder counts can be out of date (a "796 seeders" pack once had 5 people online), so the top few
// candidates are warmed up when a page opens, and Play passes over one that turns out to have almost nobody (media.pickLive).
// For playing one episode, a release of just that episode starts much sooner than a season pack (whose pieces are
// spread over every episode, so fewer people have the ones needed). Packs only when there's no decent single.
// A single only counts when it's nearly as good as the best source overall and isn't a bad one (media.badSource):
// a Spanish-only HDTV file once beat every English 1080p pack for The Mandalorian S1E5 just for being the only single.
// HDR / Dolby Vision copies only when there's nothing else (unless Settings asks for 4K): Bloodhounds E7 came from a
// "DV.HDR10" pack picked for having the most people connected, and the player couldn't show it.
const HDR = /hdr|dolby ?vision|\bdv\b/i
const forPlaying = (all, options = {}) => {
  const plain = settings.quality === '4k' ? all : all.filter((s) => !HDR.test(`${s.quality || ''} ${s.release || ''} ${s.filename || ''}`))
  const list = plain.length ? plain : all
  // Packs only matter for an episode. A movie's sources are all one film, however differently their files are named
  // (Last Breath: 50 normal copies counted as "packs", and Play skipped them for worse ones).
  const episodic = list.some((s) => /\bS\d{1,2}E\d{1,4}\b|\b\d{1,2}x\d{2,3}\b|\bE(p(isode)?)?[ ._-]?\d{2,4}\b| - \d{2,4}\b/i.test(`${s.filename || ''} ${s.release || ''}`))
  if (!episodic) return list
  const top = list.length ? Math.max(...list.map((s) => media.scoreStream(s, options))) : 0
  const singles = list.filter((s) => !isPack(s) && s.seeders >= 10 && !media.badSource(s) && media.scoreStream(s, options) >= top - 200)
  return singles.length ? singles : list
}

// A source warmed up for 15 s with nobody connecting is passed over (Bloodhounds: "26 found", none ever connected).
const deadSource = (s) => {
  const now = torrents.live(s.infoHash)
  return Boolean(now && now.peers === 0 && now.since && Date.now() - now.since > 15000)
}
function pickBest(list, options = {}) {
  const top = media.rankStreams(forPlaying(list, options), options).slice(0, 5)
  const alive = top.filter((s) => !deadSource(s))
  const ranked = (alive.length ? alive : top).slice(0, 3)
  const choice = media.pickLive(ranked, torrents.live, options)
  // Which one Play took, and what the others had connected right then (for working out slow starts later).
  if (choice) note(`Play picked ${choice.infoHash.slice(0, 8)} from ${ranked.map((s) => `${s.infoHash.slice(0, 8)}=${torrents.live(s.infoHash)?.peers ?? '-'}`).join(' ')}`)
  return choice
}
const warmTop = (list, options = {}) => media.rankStreams(forPlaying(list, options), options).slice(0, 5).forEach((s) => torrents.warm(s.infoHash, s.trackers))

// ----- Movies and shows -----

route('GET', '/api/catalog', async (req, res, q) => {
  // With no words or filters (the Popular rows and banner), this week's most popular, so they keep changing.
  const page = Math.min(40, Math.max(1, Number(q.get('page')) || 1))
  const minRating = [6, 7, 8].includes(Number(q.get('minRating'))) ? Number(q.get('minRating')) : 0
  const plain = !q.get('search') && !q.get('genre') && !q.get('year') && !q.get('sort') && !minRating && !q.get('theme') && page === 1
  // A theme (heist, martial arts...) comes from TMDB's keywords, with the other filters; words typed narrow it by title.
  if (q.get('theme')) {
    const year = /^(19|20)\d\d$/.test(q.get('year') || '') ? Number(q.get('year')) : undefined
    let themed = await recs.themed(q.get('type'), { theme: q.get('theme'), genre: q.get('genre'), year, minRating, sort: q.get('sort'), page })
    if (!themed) return send(res, 200, [])
    const words = String(q.get('search') || '').toLowerCase().trim()
    if (words) themed = themed.filter((m) => String(m.name || '').toLowerCase().includes(words))
    if (q.get('sort') === 'critics' || q.get('sort') === 'audience') themed = await media.byRottenTomatoes(await media.withRatings(themed), q.get('sort'))
    return send(res, 200, seen.decorate(withSources(themed), { keepOrder: true }))
  }
  let list = (plain && await recs.popularThisWeek(q.get('type')).catch(() => null)) ||
    await media.catalog(q.get('type'), { search: q.get('search'), genre: q.get('genre'), year: q.get('year'), sort: q.get('sort'), page })
  // Anime has its own tab: only a search by words still finds it here.
  if (!q.get('search')) list = await animeids.withoutAnime(list, media.meta)
  // At least this IMDb rating (searches come without ratings, so theirs are looked up first).
  if (minRating) list = (q.get('search') ? await media.withRatings(list) : list).filter((m) => Number(m.rating) >= minRating)
  // Searches carry no ratings, so "Top rated" fills them in and orders by them.
  if (q.get('search') && q.get('sort') === 'rating') list = (await media.withRatings(list)).sort((x, y) => (Number(y.rating) || 0) - (Number(x.rating) || 0))
  // Rotten Tomatoes order: critics or audience (looked up per title, see media.js).
  if (q.get('sort') === 'critics' || q.get('sort') === 'audience') list = await media.byRottenTomatoes(await media.withRatings(list), q.get('sort'))
  send(res, 200, seen.decorate(withSources(list), { keepOrder: Boolean(q.get('search')) }))
})

// Posters already on the page whose titles turned out to have no sources (see available.js).
route('POST', '/api/no-sources', async (req, res) => {
  const ids = (await readBody(req)).ids
  send(res, 200, without(Array.isArray(ids) ? ids.slice(0, 500).map(String) : []))
})

// The search filters, checked (AniList only takes its own words for these).
const SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL']
const FORMATS = ['TV', 'TV_SHORT', 'MOVIE', 'SPECIAL', 'OVA', 'ONA', 'MUSIC', 'MANGA', 'NOVEL', 'ONE_SHOT']
const STATUSES = ['FINISHED', 'RELEASING', 'NOT_YET_RELEASED', 'CANCELLED', 'HIATUS']
const SORTS = ['TRENDING_DESC', 'POPULARITY_DESC', 'SCORE_DESC', 'START_DATE_DESC', 'START_DATE', 'TITLE_ROMAJI']
const pickFrom = (list, value) => (list.includes(value) ? value : undefined)
const filtersOf = (q) => ({
  genre: q.get('genre') ? String(q.get('genre')).slice(0, 40) : undefined,
  year: /^(19|20)\d\d$/.test(q.get('year') || '') ? Number(q.get('year')) : undefined,
  season: pickFrom(SEASONS, q.get('season')), format: pickFrom(FORMATS, q.get('format')), status: pickFrom(STATUSES, q.get('status')),
  country: pickFrom(['JP', 'KR', 'CN', 'TW'], q.get('country')), sort: pickFrom(SORTS, q.get('sort')),
  tag: q.get('tag') ? String(q.get('tag')).slice(0, 40) : undefined,
  minScore: [50, 60, 70, 80, 85].includes(Number(q.get('minScore'))) ? Number(q.get('minScore')) : undefined,
  source: pickFrom(['ORIGINAL', 'MANGA', 'LIGHT_NOVEL', 'WEB_NOVEL', 'NOVEL', 'VIDEO_GAME', 'VISUAL_NOVEL', 'OTHER'], q.get('source')),
  webtoon: q.get('webtoon') === '1' || undefined, // manga: long-strip webtoons only
  page: Math.min(40, Math.max(1, Number(q.get('page')) || 1)), // more of the same, for the results that keep loading as you scroll
})

// Episodes and movies on your PC: in your Movies & Shows folder, or downloaded by Kotatsu (those play straight from the
// file, with no source lookup first).
const downloadedFile = (videoId) => torrents.list().find((j) => j.mode === 'download' && j.done && j.meta?.videoId === videoId && j.filePath && fs.existsSync(j.filePath))?.filePath
function videosOnPC(id) {
  const ids = new Set(local.videosOf(id))
  for (const j of torrents.list()) if (j.mode === 'download' && j.done && j.meta?.id === id && j.meta.videoId && j.filePath && fs.existsSync(j.filePath)) ids.add(j.meta.videoId)
  return [...ids]
}

route('GET', '/api/meta', async (req, res, q) => {
  const m = await media.meta(q.get('type'), q.get('id'))
  send(res, 200, { ...m, onPC: videosOnPC(q.get('id')), seen: m.type === 'movie' && seen.isSeen(m) })
})

// Seen / not seen, from a poster or a movie's page (and to your other device through the cloud mailbox).
route('POST', '/api/seen', async (req, res) => {
  const b = await readBody(req)
  seen.mark(b.id, b.seen)
  if (b.seen) planning.done(b.id)
  cloud.syncSoon()
  send(res, 200, { id: b.id, seen: Boolean(b.seen) })
})

// Planning: the bookmark on a poster or a movie's or show's page (planning.js).
route('GET', '/api/planning', async (req, res) => send(res, 200, seen.decorate(planning.list()).filter((m) => !m.seen)))
route('POST', '/api/planning', async (req, res) => {
  const b = await readBody(req)
  planning.set(b.item, Boolean(b.on))
  cloud.syncSoon()
  send(res, 200, { id: b.item?.id, on: Boolean(b.on) })
})
// Recommended for you (Home, Film & TV, Anime, Manga): saved picks, worked out in the background (recs.js).
route('GET', '/api/recommended', async (req, res, q) => send(res, 200, seen.decorate(withSources(await recs.forPage(q.get('kind'))))))
// Because you watched X, genre rows and more for one tab (film, anime or manga): see discover.js.
route('GET', '/api/discover', async (req, res, q) => {
  const r = await discover.forTab(q.get('tab'))
  if (!r) return send(res, 404, { error: 'Unknown tab' })
  // Every row's titles checked together (one wait, not one per row); titles with no sources leave, and so do emptied rows.
  const all = [...r.because, ...r.genres, ...r.extra].flatMap((row) => row.list)
  const kept = new Set(withSources(all))
  const mark = (rows) => rows.map((row) => ({ ...row, list: seen.decorate(row.list.filter((m) => kept.has(m))) })).filter((row) => row.list.length)
  send(res, 200, { ...r, because: mark(r.because), genres: mark(r.genres), extra: mark(r.extra) })
})

// Your Letterboxd export (the .zip, or watched.csv from it), added from Settings.
route('POST', '/api/seen/import', async (req, res) => {
  const r = seen.importExport(Buffer.from(String((await readBody(req)).data || ''), 'base64'))
  cloud.syncSoon()
  send(res, 200, r)
})

// Opening and ending times for an anime episode, from AniSkip (community timestamps, keyed by MyAnimeList ID).
const skipCache = new Map()
// TV shows: intro times from introdb.app (community, by IMDb id and episode). Only the intro; not every show has them.
route('GET', '/api/skips', async (req, res, q) => {
  const mal = Number(q.get('mal'))
  const ep = Number(q.get('ep'))
  const len = Number(q.get('len')) || 0
  const tv = /^(tt\d+):(\d+):(\d+)$/.exec(q.get('video') || '')
  if (tv) {
    const cacheKey = tv[0]
    if (!skipCache.has(cacheKey)) {
      skipCache.set(cacheKey, fetch(`https://api.introdb.app/intro?imdb_id=${tv[1]}&season=${tv[2]}&episode=${tv[3]}`, { signal: AbortSignal.timeout(8000) })
        .then((r) => r.json())
        .then((d) => (Number.isFinite(d.start_sec) && d.end_sec > d.start_sec ? [{ type: 'op', start: d.start_sec, end: d.end_sec }] : []))
        .catch(() => { skipCache.delete(cacheKey); return [] }))
    }
    return send(res, 200, await skipCache.get(cacheKey))
  }
  if (!mal || !ep) return send(res, 200, [])
  const cacheKey = `${mal}:${ep}`
  if (!skipCache.has(cacheKey)) {
    // Anime: openings, endings, recaps, and openings / endings that play over the story (mixed).
    skipCache.set(cacheKey, fetch(`https://api.aniskip.com/v2/skip-times/${mal}/${ep}?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=${Math.round(len)}`, { signal: AbortSignal.timeout(8000) })
      .then((r) => r.json())
      .then((d) => (d.results || []).map((r) => ({ type: r.skipType, start: r.interval.startTime, end: r.interval.endTime, length: r.episodeLength })))
      .catch(() => { skipCache.delete(cacheKey); return [] }))
  }
  const skips = await skipCache.get(cacheKey)
  // Times belong to a particular release; if this file is a lot longer or shorter, they would land in the wrong place.
  send(res, 200, skips.filter((s) => !len || !s.length || Math.abs(s.length - len) < 20))
})

// Intro and recap found by listening (when the databases have nothing): compares this episode's audio with a
// neighbouring episode on your PC. Starts it and answers at once; the player asks again until it's done.
function episodeFileOnPC(videoId, anilistId, episode) {
  if (anilistId) return anime.fileFor(Number(anilistId), Number(episode)) || null
  const download = torrents.list().find((j) => j.mode === 'download' && j.done && j.meta?.videoId === videoId && j.filePath)
  return download?.filePath || local.fileFor(videoId) || null
}
// The episodes either side of one, for listening: on your PC, or gone to the Recycle Bin after you watched them (their
// fingerprints were kept). null when there's none to compare with.
function listenPlan(anilistId, tv, ep) {
  const episodeId = (n) => (anilistId ? `al${anilistId}:${n}` : `${tv[1]}:${tv[2]}:${n}`)
  const fileOf = (n) => (n < 0 ? null : anilistId ? episodeFileOnPC(null, anilistId, n) : episodeFileOnPC(episodeId(n)))
  const neighbour = (n) => {
    const f = fileOf(n)
    return n >= 0 && (f || introdetect.hasPrint(episodeId(n))) ? { id: episodeId(n), file: f || null } : null
  }
  const previous = neighbour(ep - 1)
  const others = [neighbour(ep + 1), previous, neighbour(ep + 2), neighbour(ep - 2)].filter(Boolean)
  return others.length ? { id: episodeId(ep), others, previous, fileOf } : null
}

// While you watch an episode, the next one (if it's on your PC) is listened to as well, so its Skip button is there
// from its first second instead of turning up partway through the opening.
function listenAhead(anilistId, tv, ep) {
  const plan = listenPlan(anilistId, tv, ep + 1)
  const file = plan?.fileOf(ep + 1)
  if (!file) return
  let size = 0
  try { size = fs.statSync(file).size } catch { return }
  if (introdetect.known(plan.id, size) || introdetect.busy(plan.id) || introdetect.failed(plan.id)) return
  introdetect.detect(plan.id, { file, size, stream: false, others: plan.others, previous: plan.previous })
}

route('GET', '/api/skips/listen', async (req, res, q) => {
  const found = torrents.get(q.get('key'))
  const meta = found?.meta || {}
  const anilistId = meta.type === 'anime' ? meta.anilistId : null
  const tv = /^(tt\d+):(\d+):(\d+)$/.exec(meta.videoId || '')
  if (!found || (!anilistId && !tv)) return send(res, 200, { parts: [], pending: false })
  const ep = Number(anilistId ? meta.episode : tv[3])
  const id = anilistId ? `al${anilistId}:${meta.episode}` : meta.videoId
  const size = found.size || 0
  const done = introdetect.known(id, size)
  if (done) {
    listenAhead(anilistId, tv, ep)
    return send(res, 200, { parts: done, pending: false })
  }
  if (introdetect.failed(id)) return send(res, 200, { parts: [], pending: false, reason: 'listening failed' })
  if (!introdetect.busy(id)) {
    const onDisk = Boolean(found.done && found.filePath && fs.existsSync(found.filePath))
    // Streaming: only when you're watching from near the start (otherwise the intro is behind you, and reading the
    // first minutes would only take speed from the video), and once the video has had a moment to get going.
    if (!onDisk) {
      if (Number(q.get('at')) > 300) return send(res, 200, { parts: [], pending: false, reason: 'past the start' })
      if (Date.now() - (found.playingSince || 0) < 20000) return send(res, 200, { parts: [], pending: true })
    }
    const plan = listenPlan(anilistId, tv, ep)
    if (!plan) return send(res, 200, { parts: [], pending: false, reason: 'no other episode on your PC' })
    const file = onDisk ? found.filePath : `http://127.0.0.1:${port}/raw/${found.key}`
    introdetect.detect(id, { file, size, stream: !onDisk, others: plan.others, previous: plan.previous })
      .then(() => listenAhead(anilistId, tv, ep))
  }
  send(res, 200, { parts: [], pending: true })
})

// Download a whole season of a show. A season pack (one torrent with every episode) is used when one covers most of
// the season; other episodes get their own best source. Episodes already on your PC or downloading are skipped.
route('POST', '/api/series/download-season', async (req, res) => {
  const b = await readBody(req)
  const season = Number(b.season)
  const m = await media.meta('series', String(b.id || ''))
  const onPC = new Set(local.videosOf(m.id))
  const have = new Set(torrents.list().filter((j) => j.mode === 'download' && j.meta?.videoId).map((j) => j.meta.videoId))
  const episodes = m.episodes.filter((e) => e.season === season && !onPC.has(e.id) && !have.has(e.id))
  if (!episodes.length) return send(res, 200, { queued: 0, pack: false, missing: [] })
  // A lookup that fails (Torrentio busy) is tried again instead of quietly leaving that episode out.
  const lists = await inTurns(episodes, 4, (e) => streamsTried('series', e.id))
  const covers = new Map()
  for (const list of lists) for (const hash of new Set(list.map((s) => s.infoHash))) covers.set(hash, (covers.get(hash) || 0) + 1)
  const options = { country: m.country || '', episode: true }
  const ranked = media.rankStreams(lists.flat().filter((s) => s.seeders >= 3), options)
  const pack = ranked.find((s) => covers.get(s.infoHash) >= Math.max(2, Math.ceil(episodes.length * 0.6)))?.infoHash || null
  let queued = 0
  const queue = (stream, e) => {
    const meta = {
      id: m.id, type: 'series', name: m.name, poster: m.poster, background: m.background, logo: m.logo, country: m.country,
      videoId: e.id, season: e.season, episode: e.episode, episodeName: e.name || '',
    }
    return torrents.open({ infoHash: stream.infoHash, fileIdx: stream.fileIdx, trackers: stream.trackers || [], title: m.name, kind: 'series', meta, mode: 'download' })
  }
  // Torrentio doesn't always list the pack for every episode in it (Korra S4E13): those are looked for inside the
  // pack first, and only get a separate source if the pack really doesn't have them.
  const notListed = []
  let packJob = null
  let packTrackers = []
  const missing = []
  episodes.forEach((e, i) => {
    const inPack = pack && lists[i].find((s) => s.infoHash === pack)
    if (pack && !inPack) return notListed.push(i)
    const stream = inPack || media.bestStream(lists[i], options)
    if (!stream) return missing.push(e.episode)
    const job = queue(stream, e)
    if (inPack) { packJob ||= job; packTrackers = stream.trackers || [] }
    queued++
  })
  if (notListed.length) {
    const ready = packJob ? await Promise.race([packJob.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 60000))]).catch(() => false) : false
    const files = ready ? await torrents.filesIn(pack, packTrackers).catch(() => []) : []
    for (const i of notListed) {
      const e = episodes[i]
      const at = episodeInPack(files, e.season, e.episode)
      const stream = at >= 0 ? { infoHash: pack, fileIdx: files[at].idx ?? at, trackers: packTrackers } : media.bestStream(lists[i], options)
      if (!stream) { missing.push(e.episode); continue }
      if (at < 0) note(`${m.name} S${e.season}E${e.episode} isn't in the season pack, so it comes from another source`)
      queue(stream, e)
      queued++
    }
  }
  if (missing.length) note(`${m.name} season ${season}: no source found for episode ${missing.join(', ')}`)
  send(res, 200, { queued, pack: Boolean(pack), missing: missing.sort((x, y) => x - y) })
})

// Torrentio lookups for downloads: up to 3 tries, a little apart, so a busy moment doesn't lose an episode.
async function streamsTried(type, id) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await media.streams(type, id)
    } catch (error) {
      if (attempt >= 2) return []
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
  }
}

// ----- Keep the next episodes ready -----
// While you watch an episode of a show or anime, the next two are downloaded in the background (from the same pack
// when they're in it), so Next always plays from your PC. Already on your PC or downloading: left alone.
const AHEAD = 2
const aheadBusy = new Set()
const aheadTurn = new Map() // show -> how many times an episode of it was opened (the newest one decides)
async function readyAhead({ meta = {}, infoHash = null, fileName = '', playing = null }) {
  if (meta.private || TESTING_COPY || pcsync.enabled) return // PC only: on the phone it could use up mobile data
  const isAnime = meta.type === 'anime' && meta.anilistId && meta.episode
  const tv = /^(tt\d+):(\d+):(\d+)$/.exec(meta.videoId || '')
  if (!isAnime && !tv) return
  const showId = isAnime ? `al${meta.anilistId}` : tv[1]
  const turn = (aheadTurn.get(showId) || 0) + 1
  aheadTurn.set(showId, turn)
  // Streaming the current one: the next ones wait until it has mostly loaded (or closed), so they never slow it down.
  if (playing) {
    for (let waited = 0; waited < 3 * 60 * 60 * 1000; waited += 20000) {
      const j = torrents.get(playing)
      if (!j || j.done || (j.size && j.downloaded / j.size > 0.9)) break
      await new Promise((r) => setTimeout(r, 20000))
      if (aheadTurn.get(showId) !== turn) return // moved on to another episode: that one takes over
    }
  }
  if (aheadBusy.has(showId) || aheadTurn.get(showId) !== turn) return
  aheadBusy.add(showId)
  try {
    let upcoming = []
    let zip = null
    if (isAnime) {
      const [m, z] = await Promise.all([anilist.media(meta.anilistId), anime.aniZip(Number(meta.anilistId))])
      zip = z
      const list = anime.episodeList(m, z)
      upcoming = list.filter((e) => e.episode > Number(meta.episode)).sort((a, b) => a.episode - b.episode).slice(0, AHEAD)
        .map((e) => ({ videoId: `al${meta.anilistId}:${e.episode}`, season: null, episode: e.episode, episodeName: e.name || '' }))
    } else {
      const m = await media.meta('series', tv[1])
      const eps = m.episodes.filter((e) => e.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode)
      const at = eps.findIndex((e) => e.id === meta.videoId)
      if (at < 0) return
      const today = Date.now()
      upcoming = eps.slice(at + 1, at + 1 + AHEAD).filter((e) => !e.released || Date.parse(e.released) <= today)
        .map((e) => ({ videoId: e.id, season: e.season, episode: e.episode, episodeName: e.name || '' }))
    }
    const downloading = new Set(torrents.list().filter((j) => j.mode === 'download' && j.meta?.videoId).map((j) => j.meta.videoId))
    const missing = upcoming.filter((e) => !downloading.has(e.videoId) && !(isAnime ? anime.fileFor(Number(meta.anilistId), e.episode) : local.fileFor(e.videoId) || downloadedFile(e.videoId)))
    if (!missing.length) return
    // The torrent playing now: if it's a pack with the next episodes in it, they come from it.
    const files = infoHash ? await torrents.filesIn(infoHash, []).catch(() => []) : []
    let english = DUBBED_NAME.test(fileName)
    for (const e of missing) {
      let stream = null
      const inPack = files.length > 1 ? (isAnime ? animeEpisodeInPack(files, e.episode) : episodeInPack(files, e.season, e.episode)) : -1
      if (inPack >= 0) stream = { infoHash, fileIdx: files[inPack].idx ?? inPack, trackers: [] }
      else {
        const list = await streamsTried('series', isAnime ? `kitsu:${zip?.kitsu}:${e.episode}` : e.videoId)
        if (infoHash && !fileName) {
          const now = list.find((s) => s.infoHash === infoHash)
          if (now) english = media.DUBBED.test(`${now.release} ${now.filename}`)
        }
        // The same torrent if it has this episode too; otherwise the source most people actually connect to right now
        // (Torrentio's counts go stale: Bloodhounds E4 listed 20, 1-2 ever connected, 0.17 MB/s).
        stream = list.find((s) => s.infoHash === infoHash) || await bestLive(list.filter((s) => !media.badSource(s)), { english: isAnime && english, country: meta.country || '', episode: !isAnime })
      }
      if (!stream) continue
      const { position, duration, finished, stream: _s, updated, synced, started, next, ...base } = meta
      torrents.open({ infoHash: stream.infoHash, fileIdx: stream.fileIdx, trackers: stream.trackers || [], title: meta.name || '', kind: isAnime ? 'anime' : 'series', meta: { ...base, ...e, ahead: true }, mode: 'download' })
      note(`keeping ${meta.name} ${e.season ? `S${e.season}E${e.episode}` : `episode ${e.episode}`} ready${inPack >= 0 ? ' (from the same pack)' : ''}`)
    }
  } catch (error) {
    note(`couldn't get the next episodes of ${meta.name || 'a show'} ready: ${error.message}`)
  } finally {
    aheadBusy.delete(showId)
  }
}
// Warms the top few sources, then picks like Play does (people connected right now, among ones about as good).
async function bestLive(list, options = {}) {
  if (!list.length) return null
  media.rankStreams(forPlaying(list, options), options).slice(0, 5).forEach((s) => torrents.warm(s.infoHash, s.trackers))
  await new Promise((r) => setTimeout(r, 20000))
  return pickBest(list, options)
}
// A download is too slow when it's under half the speed the file needs to play (its size over a usual runtime),
// and never counts as fine under 100 KB/s. Bloodhounds E4: 2.7 GB needs ~0.75 MB/s, it crawled at 0.17.
const tooSlow = (j, rate) => {
  const runtime = j.kind === 'movie' ? 110 * 60 : 45 * 60
  const need = Math.max(100 * 1024, (j.size || 0) / runtime / 2)
  return rate < need && (j.speed || 0) < need
}
const DUBBED_NAME = /\bdub(bed|s)?\b|english[ ._-]?(audio|dub)|\beng[ ._-]?dub/i
const TESTING_COPY = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW) && !process.env.KOTATSU_TEST_AHEAD

// ----- Downloads that got stuck -----
// A download of an episode or film that has crawled (under half the speed it needs to play, see tooSlow) for 5 minutes
// moves to the best other source with people connecting to it (not one it already tried, never a wrong-language or cam copy). Not while it's being watched
// (the player offers other sources itself). At most 3 moves per episode.
const slowSince = new Map() // key -> { since, at, bytes }
const STUCK_AFTER = (process.env.KOTATSU_TEST_AHEAD && Number(process.env.KOTATSU_STUCK_MS)) || 5 * 60 * 1000 // test copies can shorten it
async function moveStuckDownloads() {
  if (TESTING_COPY) return
  const now = Date.now()
  const live = new Set()
  for (const j of torrents.list()) {
    if (j.mode !== 'download' || j.done || j.paused || j.meta?.private || !['series', 'anime', 'movie'].includes(j.kind)) continue
    if (!(j.meta?.videoId || (j.kind === 'movie' && /^tt\d+$/.test(j.meta?.id || '')))) continue
    live.add(j.key)
    const bytes = j.downloaded || 0
    const last = slowSince.get(j.key)
    if (!last) { slowSince.set(j.key, { since: now, at: now, bytes }); continue }
    const rate = (bytes - last.bytes) / Math.max(1, (now - last.at) / 1000)
    // The whole torrent's speed counts too: in a healthy pack some episodes just wait their turn.
    if (!tooSlow(j, rate)) { slowSince.set(j.key, { since: now, at: now, bytes }); continue }
    last.at = now
    last.bytes = bytes
    if (now - last.since < STUCK_AFTER || probes.has(j.key)) continue
    const tried = new Set([...(j.meta.tried || []), j.infoHash])
    if (tried.size > 3) continue
    slowSince.set(j.key, { since: now, at: now, bytes: j.downloaded || 0 }) // give the next check a fresh 5 minutes either way
    const isAnime = j.kind === 'anime'
    let id = j.meta.videoId || j.meta.id
    if (isAnime) {
      const zip = await anime.aniZip(Number(j.meta.anilistId)).catch(() => null)
      if (!zip?.kitsu) continue
      id = `kitsu:${zip.kitsu}:${j.meta.episode}`
    }
    const list = await streamsTried(j.kind === 'movie' ? 'movie' : 'series', id)
    const english = isAnime && media.DUBBED.test(j.fileName || '')
    const better = await bestLive(list.filter((s) => !tried.has(s.infoHash) && !media.badSource(s) && s.seeders >= 5), { english, country: j.meta.country || '', episode: j.kind === 'series' })
    if (!better) { note(`${j.title} ${j.meta.episode ?? ''}: download is stuck and there's no better source`); continue }
    torrents.open({ infoHash: better.infoHash, fileIdx: better.fileIdx, trackers: better.trackers || [], title: j.title, kind: j.kind, meta: { ...j.meta, tried: [...tried] }, mode: 'download' })
    await torrents.remove(j.key, false).catch(() => {})
    // Only this episode's half-done file goes (never the rest of a pack).
    if (j.filePath && !torrents.list().some((x) => x.filePath === j.filePath)) fs.promises.rm(j.filePath, { force: true }).catch(() => {})
    note(`${j.title} ${j.meta.season ? `S${j.meta.season}E${j.meta.episode}` : j.meta.episode ?? ''}: download was stuck, moved to another source (${better.seeders} people sharing)`)
  }
  for (const key of slowSince.keys()) if (!live.has(key)) slowSince.delete(key)
}
let movingStuck = false
setInterval(() => {
  if (movingStuck) return
  movingStuck = true
  moveStuckDownloads().catch(() => {}).finally(() => { movingStuck = false })
}, 30 * 1000)

// New episodes of shows you're watching (for the dot on the Anime tab).
route('GET', '/api/news', async (req, res) => send(res, 200, news.news()))
route('POST', '/api/news/seen', async (req, res) => send(res, 200, news.seen()))

// Movies and shows found in your Movies & Shows folder (not downloaded through Kotatsu).
// The folder is looked through when Kotatsu opens (and every 10 minutes after); the page only waits the very first time.
local.scan().catch(() => {})
route('GET', '/api/local', async (req, res) => {
  const scanning = local.scan().catch(() => {})
  if (!local.titles().length) await Promise.race([scanning, new Promise((r) => setTimeout(r, 4000))])
  const metas = await Promise.all(local.titles().map((t) => media.meta(t.type, t.id).catch(() => null)))
  send(res, 200, metas.filter(Boolean).map((m) => ({ id: m.id, type: m.type, name: m.name, year: m.year, poster: m.poster, rating: m.rating, onPC: local.videosOf(m.id).length, seen: m.type === 'movie' && seen.isSeen(m) })))
})

// The phone app at home: an episode or film your PC has (on its disk, or downloading) plays from there over Wi-Fi —
// no torrent to wait for. Away from home the PC doesn't answer, and after that it isn't asked again for a minute, so
// Play never waits on it twice.
let pcAwayUntil = 0
async function pcCopy(route, body) {
  if (!pcsync.enabled || !settings.pcLink || Date.now() < pcAwayUntil) return null
  try {
    const r = await pcsync.ask(route, { body: { ...body, forPhone: true }, wait: 2500, allow: [404] })
    if (!r.ok) return null
    const { key } = await r.json()
    return key ? { key: null, pcKey: key, url: pcsync.pcVideo(key) } : null
  } catch {
    pcAwayUntil = Date.now() + 60000
    return null
  }
}
// Save line and Japanese lines for a video playing from the PC: the PC has the file, so it does them.
route('POST', '/api/pc/save-line', async (req, res) => {
  const b = await readBody(req)
  try {
    const r = await pcsync.ask('/api/save-line', { body: { ...b, key: b.pcKey }, wait: 20000 })
    send(res, 200, await r.json())
  } catch (error) { send(res, 200, { error: error.unlinked ? error.message : 'Your PC isn’t answering, so the line couldn’t be saved.' }) }
})
route('GET', /^\/api\/pc\/jimaku\/([\w-]+)$/, async (req, res, q, [key]) => {
  try { send(res, 200, await (await pcsync.ask(`/api/jimaku/${key}`, { wait: 20000 })).json()) } catch { send(res, 200, { cues: [] }) }
})
route('GET', /^\/api\/pc\/opensubs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const lang = q.get('lang') === 'eng' ? 'eng' : 'jpn'
  try { send(res, 200, await (await pcsync.ask(`/api/opensubs/${key}?lang=${lang}`, { wait: 30000 })).json()) } catch { send(res, 200, { cues: [] }) }
})

route('POST', '/api/local/open', async (req, res) => {
  const b = await readBody(req)
  const videoId = String(b.videoId || '')
  const filePath = local.fileFor(videoId) || downloadedFile(videoId)
  if (!filePath) {
    // Still downloading (kept ready ahead, say): it plays from that download.
    const loading = downloadingNow(videoId)
    if (loading) { readyAhead({ meta: b.meta || {}, infoHash: loading.infoHash, playing: loading.key }); return send(res, 200, { key: loading.key }) }
    // Continue on this phone while this PC streams it: the phone reads this PC's stream (it already has the part
    // you're at) instead of starting its own torrent from nothing, which sat loading (Clayface, 2026-12-17).
    const streaming = b.forPhone ? streamingNow(videoId) : null
    if (streaming) { streaming.phone = true; return send(res, 200, { key: streaming.key }) }
    const pc = await pcCopy('/api/local/open', { videoId, meta: b.meta || {} })
    if (pc) return send(res, 200, pc)
    return send(res, 404, { error: "That file isn't on your PC any more." })
  }
  const opened = torrents.openLocal({ filePath, title: String(b.meta?.name || ''), kind: b.meta?.type === 'series' ? 'series' : 'movie', meta: b.meta || {}, forPhone: Boolean(b.forPhone) })
  readyAhead({ meta: b.meta || {}, infoHash: fromDownload(filePath)?.infoHash || null, fileName: path.basename(filePath) })
  send(res, 200, { key: opened.key })
})
const downloadingNow = (videoId) => videoId && torrents.list().find((j) => j.mode === 'download' && !j.done && !j.paused && !j.error && j.meta?.videoId === videoId)
const streamingNow = (videoId) => {
  const found = videoId && torrents.list().find((j) => j.mode === 'stream' && !j.error && j.meta?.videoId === videoId)
  return found ? torrents.get(found.key) : null
}
// A stream the phone carried on with stays open after this PC's player closes, until the phone has stopped reading it
// for 10 minutes (closing it deletes its cache, which would cut the phone off mid-film).
function closeWhenPhoneDone(key) {
  const found = torrents.get(key)
  if (!found) return
  clearTimeout(found.phoneTimer)
  found.phoneTimer = setTimeout(() => {
    const still = torrents.get(key)
    if (still && still.readers <= 0) torrents.close(key).catch(() => {})
    else if (still) closeWhenPhoneDone(key)
  }, 600000)
}
// A file an unfinished download is still writing doesn't count as on your PC yet (playing half a file fails).
anime.setStillWriting((filePath) => {
  const name = path.basename(filePath)
  return torrents.list().some((j) => j.mode === 'download' && !j.done && (j.filePath === filePath || (j.fileName && j.fileName === name)))
})
const fromDownload = (filePath) => torrents.list().find((j) => j.mode === 'download' && j.filePath === filePath)

route('GET', '/api/streams', async (req, res, q) => {
  standAside()
  const list = await media.streams(q.get('type'), q.get('id'))
  heard(String(q.get('id') || ''), list.length)
  // The title's country, so a dub in another language isn't taken for the original (cached; never holds Play up long).
  const m = await Promise.race([media.meta(q.get('type'), String(q.get('id') || '').split(':')[0]).catch(() => null), new Promise((r) => setTimeout(r, 1500))])
  const options = { country: m?.country || '', episode: q.get('type') === 'series' }
  send(res, 200, { streams: media.rankStreams(list, options), best: pickBest(list, options) })
})

// ----- Play and Download -----

// A download's pages, kept for when there's no internet (the phone away from Wi-Fi): fetching them once now saves
// the answers (the same saved answers every page falls back on), so its title page opens and it plays offline.
function keepForOffline(meta = {}) {
  if (meta.private) return
  if (meta.anilistId && meta.type !== 'manga') {
    anilist.media(meta.anilistId).catch(() => {})
    anime.aniZip(Number(meta.anilistId)).catch(() => {})
  }
  const tt = /^(tt\d+)/.exec(meta.videoId || meta.id || '')
  if (tt) media.meta(meta.type === 'series' || /:\d+:\d+$/.test(meta.videoId || '') ? 'series' : 'movie', tt[1]).catch(() => {})
}

route('POST', '/api/open', async (req, res) => {
  const body = await readBody(req)
  if (!/^[0-9a-f]{40}$/.test(body.infoHash || '')) return send(res, 400, { error: 'Missing stream' })
  if (body.mode === 'download') keepForOffline(body.meta)
  if (body.meta?.private) await extras.onPrivateOpen?.() // a private video: the add-on forgets what it was showing
  const opened = torrents.open({
    infoHash: body.infoHash,
    fileIdx: body.fileIdx,
    trackers: (body.trackers || []).filter((t) => typeof t === 'string').slice(0, 30),
    title: String(body.title || ''),
    kind: body.kind === 'anime' ? 'anime' : body.kind === 'series' ? 'series' : 'movie',
    meta: body.meta || {},
    mode: body.mode === 'download' ? 'download' : 'stream',
  })
  if (body.mode !== 'download') readyAhead({ meta: body.meta || {}, infoHash: body.infoHash, playing: opened.key })
  send(res, 200, { key: opened.key })
})

route('GET', '/api/jobs', async (req, res) => send(res, 200, [...torrents.list(), ...manga.list()]))

route('POST', /^\/api\/jobs\/([\w-]+)\/(pause|resume|remove|close)$/, async (req, res, q, [key, action]) => {
  const body = await readBody(req)
  if (webJobs.has(key)) {
    if (action === 'remove' || action === 'close') { player.stop(key, true); probes.delete(key); webJobs.delete(key) }
    return send(res, 200, { ok: true })
  }
  if (key.startsWith('manga-')) {
    manga.removeJob(key, Boolean(body.deleteFile))
    return send(res, 200, { ok: true })
  }
  if (action === 'pause') await torrents.pause(key)
  if (action === 'resume') torrents.resume(key)
  let recycled = null
  if (action === 'close' && settings.afterFinish === 'delete') {
    // Finished it this time (not just marked watched from before) and closed the player: its file goes to the Recycle
    // Bin, whether Kotatsu downloaded it or it was already in your folders (once the player has let go of it).
    const watchedJob = torrents.get(key)
    const watched = watchedJob?.meta
    const p = watched?.id && progress[watched.id]
    if (p?.finished && p.videoId === watched.videoId && p.updated >= (watchedJob.playingSince || Infinity)) {
      const extra = (watchedJob.mode === 'local' || watchedJob.mode === 'download') && watchedJob.done && watchedJob.filePath ? [watchedJob.filePath] : []
      const { copies, files } = episodeFiles(watched, extra)
      setTimeout(() => binEpisode(watched, copies, files).catch(() => {}), 2500)
      if (files.size) {
        const hasEpisode = watched.episode !== null && watched.episode !== undefined
        recycled = hasEpisode ? `episode ${watched.episode}` : watched.name
        note(`moved ${watched.name} ${watched.episode ?? ''} to the Recycle Bin after watching`)
      }
    }
  }
  if (action === 'remove' || action === 'close') {
    discord.stopped()
    player.stop(key, true)
    probes.delete(key)
    if (action === 'remove') await torrents.remove(key, Boolean(body.deleteFile))
    else if (torrents.get(key)?.phone) closeWhenPhoneDone(key)
    else {
      // A word's picture and sound still being cut from it (10 s at most): the stream goes once they're done, behind this
      // answer, so Back doesn't wait. Opened again by then (its details asked for anew), it stays.
      const cutting = words.cutting(key)
      if (cutting) cutting.then(() => (probes.has(key) ? null : torrents.close(key))).catch(() => {})
      else await torrents.close(key)
    }
  }
  send(res, 200, { ok: true, recycled })
})

// The file itself, with Range support, so ffmpeg can jump around in it.
route('GET', /^\/raw\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  await readyToRead(found)
  const size = found.size
  let start = 0
  let end = size - 1
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
  if (range) {
    if (range[1]) start = Number(range[1])
    if (range[2]) end = Math.min(Number(range[2]), size - 1)
    if (!range[1] && range[2]) [start, end] = [size - Number(range[2]), size - 1]
  }
  if (start > end || start >= size) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` })
    return res.end()
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  })
  found.readers++
  const asked = Date.now()
  const stream = await torrents.readStream(found, start, end)
  // A slow start is nearly always ffprobe/ffmpeg waiting here for a particular part of the file: note which part.
  stream.once('data', () => {
    const waited = Date.now() - asked
    if (waited > 1500) note(`${logName(found)}: waited ${waited}ms for the part at ${Math.round((start / size) * 1000) / 10}% (${Math.round((end - start + 1) / 1048576)} MB asked)`)
  })
  res.on('close', () => {
    found.readers--
    stream.destroy()
  })
  stream.on('error', () => res.destroy())
  stream.pipe(res)
})

route('GET', /^\/api\/probe\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const info = await probeFor(found)
  const extra = sidecarSubs(found).map(({ file, ...rest }) => rest)
  send(res, 200, extra.length ? { ...info, subs: [...info.subs, ...extra] } : info)
})

// The video for the player, from `t` seconds. The reply's header says where it really starts (a keyframe).
route('GET', /^\/media\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const info = await probeFor(found)
  const input = inputFor(found)
  const wanted = Math.max(Number(q.get('t')) || 0, 0)
  if (process.env.KOTATSU_SHOTS) console.log(`media request t=${wanted} range=${req.headers.range || '-'} at ${new Date().toISOString().slice(11, 23)}`)
  const can = { hevc: q.get('hevc') === '1', av1: q.get('av1') === '1', vp9: false }
  const { child, firstVideoTime } = player.stream(key, input, info, { start: wanted, audio: Number(q.get('audio')) || 0, can, onDisk: found.done })
  res.on('close', () => { if (child.exitCode === null) child.kill('SIGKILL') })
  // The reply waits until ffmpeg says where the feed really starts, so the player can place it exactly.
  const t1 = Date.now()
  const start = await firstVideoTime()
  note(`${logName(found)}: first picture after ${Date.now() - t1}ms more (from ${wanted}s)`)
  if (start === null) {
    if (!res.headersSent && !res.destroyed) send(res, 502, { error: "Couldn't read the video." })
    return
  }
  if (res.destroyed) return
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'X-Start': String(start), 'X-Codecs': player.outputCodecs(info, can) })
  child.stdout.pipe(res)
})

route('GET', /^\/api\/subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const n = Number(q.get('track'))
  if (n >= 1000) {
    const file = sidecarSubs(found).find((s) => s.n === n)?.file
    return send(res, 200, { cues: file ? await player.readSubtitleFile(file) : [], complete: true })
  }
  if (found.done && found.filePath) return send(res, 200, { cues: await player.wholeTrack(key, found.filePath, n, await probeFor(found)), complete: true })
  send(res, 200, { cues: player.subtitlesSoFar(key, n), complete: false })
})

// A styled track (.ass) as it is, for the player to draw with its own fonts and positions: { ass, complete }.
route('GET', /^\/api\/styled-subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const n = Number(q.get('track'))
  if (n >= 1000) {
    const file = sidecarSubs(found).find((s) => s.n === n)?.file
    let ass = null
    try { if (file && /\.(ass|ssa)$/i.test(file)) ass = player.mergeAss([fs.readFileSync(file, 'utf8').replace(/^﻿/, '')]) } catch { /* unreadable */ }
    return send(res, 200, { ass, complete: true })
  }
  if (found.done && found.filePath) return send(res, 200, { ass: await player.styledWhole(key, found.filePath, n), complete: true })
  send(res, 200, { ass: player.styledSoFar(key, n), complete: false })
})

// The fonts packed in the video, for styled subtitles: their addresses.
route('GET', /^\/api\/sub-fonts\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const names = await player.fonts(key, inputFor(found))
  send(res, 200, { fonts: names.map((n) => `/api/sub-font/${key}/${encodeURIComponent(n)}`) })
})
route('GET', /^\/api\/sub-font\/([\w-]+)\/([^/]+)$/, async (req, res, q, [key, name]) => {
  const file = player.fontFile(key, decodeURIComponent(name))
  if (!file) { res.writeHead(404); return res.end() }
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'max-age=3600' })
  fs.createReadStream(file).pipe(res)
})

// ----- Anki Card Miner -----

// Save bubble in the manga reader: the picture of the box you drew is read with Windows' Japanese OCR,
// and the picture and text go to Anki Card Miner's Manga tab.
const OCR_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'ocr.ps1')
function readJapanese(file) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, '-Path', file],
      { timeout: 30000, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error) return resolve('')
        // Each line comes as "<letter size><tab><text>".
        const lines = String(stdout).split(/\r?\n/).map((l) => /^([\d.]+)\t(.*)$/.exec(l.trim())).filter(Boolean)
          .map(([, size, text]) => ({ size: Number(size), text }))
        // Furigana (the small readings beside kanji) is much smaller than the speech itself; leave it out.
        const biggest = Math.max(0, ...lines.map((l) => l.size))
        // Windows puts spaces between Japanese letters; take them out (but keep them between English words).
        const cjk = '\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef'
        const tidy = (l) => l.replace(new RegExp(`(?<=[${cjk}])\\s+|\\s+(?=[${cjk}])`, 'g'), '').trim()
        const kept = lines.filter((l) => l.size >= biggest * 0.6 || /^[0oO。]$/.test(l.text.trim())).map((l) => tidy(l.text))
        // A full stop on its own is often read as "0" or "o".
        const text = kept.map((l) => (/^[0oO]$/.test(l) ? '。' : l.replace(/(?<=[぀-ヿ一-鿿])[0oO]$/, '。'))).join('\n').replace(/\n。/g, '。')
        resolve(text)
      })
  })
}
// Smoothness goes in the log when frames are dropped, otherwise once every 5 minutes (every 10 s used to push the
// rest of the log out within an hour).
let lastSmooth = 0
route('POST', '/api/player-stats', async (req, res) => {
  const s = await readBody(req)
  const dropping = Number(s.dropped) > Math.max(2, Number(s.decoded) * 0.02)
  if (!dropping && Date.now() - lastSmooth < 5 * 60 * 1000) return send(res, 200, { ok: true })
  lastSmooth = Date.now()
  note(`smoothness: shown ${s.shown} fps, screen ticks ${s.refresh}/s, dropped ${s.dropped} of ${s.decoded}, video ${s.video}${s.fps ? ` ${s.fps}fps` : ''}, screen ${s.screen}${s.full ? ' full' : ''}`)
  send(res, 200, { ok: true })
})

route('POST', '/api/save-bubble', async (req, res) => {
  const b = await readBody(req)
  const picture = String(b.picture || '')
  if (!picture.startsWith('data:image/png;base64,')) return send(res, 400, { error: 'No picture of the bubble.' })
  // The phone app has no Japanese OCR: the picture goes to your PC, which reads it and passes it on.
  if (pcsync.enabled) {
    if (!settings.pcLink) return send(res, 200, { error: 'Link this phone with Kotatsu on your PC (Settings) to save bubbles: your PC reads the Japanese in them.' })
    return send(res, 200, pcsync.queueBubble({ picture, title: String(b.title || ''), chapter: b.chapter ?? null, page: b.page ?? null, mediaId: b.mediaId ?? null, poster: String(b.poster || '') }))
  }
  send(res, 200, await saveBubble(b))
})
async function saveBubble(b) {
  const picture = String(b.picture || '')
  const file = path.join(app.getPath('temp'), `kotatsu-bubble-${Date.now()}.png`)
  fs.writeFileSync(file, Buffer.from(picture.split(',')[1], 'base64'))
  const text = await readJapanese(file)
  fs.rm(file, { force: true }, () => {})
  if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) return { error: 'No Japanese was found in that box. Try drawing it around just the speech bubble.' }
  const bubble = { text, picture, title: String(b.title || ''), chapter: b.chapter ?? null, page: b.page ?? null, mediaId: b.mediaId ?? null, poster: String(b.poster || '') }
  let reply = await miner.manga(bubble)
  // Anki Card Miner isn't open: the bubble waits, and is added when it next opens.
  if (reply.closed) reply = miner.queueManga(bubble)
  if (reply.waiting) return reply
  return reply.error ? { error: reply.error, text } : { sentence: reply.sentence || text.replace(/\n/g, '') }
}

// The lines the player is showing, kept so Anki Card Miner can save lines while streaming.
route('POST', /^\/api\/player-subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const b = await readBody(req)
  const clean = (list) => (Array.isArray(list) ? list : []).filter((c) => c && typeof c.text === 'string').map((c) => ({ start: Number(c.start), end: Number(c.end), text: c.text }))
  found.cues = { ja: clean(b.ja), en: clean(b.en), whole: Boolean(b.whole) } // whole: every Japanese line, not only as far as the stream has got
  send(res, 200, { ok: true })
})

// The words of an anime episode: how many you know and the new ones (words.js). The last count comes first, at once;
// /fresh counts again behind it. The phone app has no Anki Card Miner, so it's told there's nothing. Switched off in
// Settings (words.on), words.js refuses them all; `off` saves the page asking for a new count, and `open`
// says which lists were last left open.
const NO_WORDS = { count: null, add: false, mark: false }
// The episode if it's open in the player now.
function playingEpisode(id, episode) {
  const open = torrents.list().find((j) => probes.has(j.key) && !j.meta?.private && Number(j.meta?.anilistId) === id && Number(j.meta?.episode) === episode)
  return open ? torrents.get(open.key) : null
}
// The Japanese lines in a subtitle file beside a video on this PC.
async function linesBeside(filePath) {
  const beside = sidecarSubs({ done: true, filePath }).find((s) => s.language === 'jpn')
  return beside ? player.readSubtitleFile(beside.file) : []
}
// A count that couldn't be made because Anki Card Miner is closed also says whether it can be opened from here.
const withOpen = (reply) => (reply?.unavailable === 'closed' ? { ...reply, canOpen: Boolean(miner.program.find()) } : reply)
// Asked every 2 seconds while a page showing "Open Anki Card Miner" waits for it, and what its button does.
route('GET', '/api/words/ready', async (req, res) => {
  if (pcsync.enabled || !words.on()) return send(res, 200, { off: true })
  send(res, 200, { open: await miner.isOpen() })
})
route('POST', '/api/words/open-miner', async (req, res) => {
  if (pcsync.enabled || !words.on() || !ownPage(req)) return send(res, 403, { error: 'Only from Kotatsu on this PC, with Japanese learning on.' })
  send(res, 200, await miner.openProgram())
})
route('GET', /^\/api\/words\/(\d+)$/, async (req, res, q, [id]) => send(res, 200, pcsync.enabled ? {} : words.counts(id)))
route('GET', /^\/api\/words\/(\d+)\/(v?\d+(?:\.\d+)?)$/, async (req, res, q, [id, episode]) => {
  const count = pcsync.enabled ? null : words.last(id, episode)
  const open = settings.wordsOpen || {}
  if (!count) return send(res, 200, { ...NO_WORDS, open, off: pcsync.enabled || !words.on() })
  const ready = await miner.isOpen()
  send(res, 200, { count: words.shown(id, count), add: ready, mark: ready, open, off: false })
})
route('GET', /^\/api\/words\/(\d+)\/(v?\d+(?:\.\d+)?)\/fresh$/, async (req, res, q, [id, episode]) => {
  if (pcsync.enabled) return send(res, 200, NO_WORDS)
  const linesFor = async () => {
    // A manga chapter or volume: only what's been read already.
    if (isVolume(episode) || textOf(id, episode) || words.last(id, episode)?.about) return mangawords.lines(id, episode) || []
    const cues = await jimaku.cuesFor(Number(id), Number(episode))
    if (cues.length) return cues
    const playing = playingEpisode(Number(id), Number(episode))
    if (playing?.cues?.whole && playing.cues.ja.length) return playing.cues.ja // Japanese only inside the video itself
    const filePath = anime.onDisk()[id]?.[episode]
    const beside = filePath ? await linesBeside(filePath).catch(() => []) : []
    if (!beside.length && jimaku.didntAnswer(Number(id), Number(episode))) throw Object.assign(new Error("Jimaku didn't answer"), { why: 'site' })
    return beside
  }
  // One at a time, so they never slow the count or a video.
  const laterTexts = async () => {
    const texts = []
    for (const [n, filePath] of Object.entries(anime.onDisk()[id] || {})) {
      if (left.signal.aborted || !words.on()) break
      if (Number(n) > Number(episode)) texts.push((await linesBeside(filePath)).map((c) => c.text).join('\n'))
    }
    return texts
  }
  const left = new AbortController()
  res.on('close', () => { if (!res.writableFinished) left.abort() }) // left before the answer, not just after it
  const reply = await words.fresh(id, episode, { linesFor, laterTexts, signal: left.signal }).catch(async (error) => {
    if (!error.why) throw error
    const ready = Boolean(words.last(id, episode)) && await miner.isOpen()
    return { count: words.last(id, episode), add: ready, mark: ready, unavailable: error.why }
  })
  if (!left.signal.aborted) send(res, 200, withOpen({ ...reply, count: words.shown(id, reply?.count) }))
})
route('POST', '/api/words/known', async (req, res) => {
  const b = await readBody(req)
  if (pcsync.enabled || !b.word) return send(res, 400, { error: 'No word came through.' })
  send(res, 200, await words.mark(b.id, b.episode, String(b.word), b.known === true))
})
route('POST', '/api/words/add', async (req, res) => {
  const b = await readBody(req)
  if (pcsync.enabled || !b.word) return send(res, 400, { error: 'No word came through.' })
  const found = playingEpisode(Number(b.id), Number(b.episode))
  const video = found && { key: found.key, input: inputFor(found), info: probeFor(found), cues: found.cues, have: (parts) => torrents.have(found.key, parts) }
  send(res, 200, video || !textOf(b.id, b.episode) ? await words.add(b.id, b.episode, String(b.word), String(b.title || ''), video) : await mangawords.add(b.id, b.episode, String(b.word), String(b.title || '')))
})
route('POST', '/api/words/add-undo', async (req, res) => {
  const b = await readBody(req)
  if (pcsync.enabled || !b.word) return send(res, 400, { error: 'No word came through.' })
  send(res, 200, await words.undoAdd(b.id, b.episode, String(b.word)))
})
// View in Anki, on a word that was added.
route('POST', '/api/words/view', async (req, res) => {
  const b = await readBody(req)
  if (pcsync.enabled || !words.on() || !ownPage(req)) return send(res, 403, { error: 'Only from Kotatsu on this PC, with Japanese learning on.' })
  const note = words.noteOf(b.id, b.episode, String(b.word)) ?? goal.noteOf(b.id, b.episode, String(b.word))
  send(res, 200, note ? await miner.viewCard(note) : { error: "That card isn't known any more. Look for the word in Anki." })
})
// The goal (goal.js): the manga chapter or volume whose words you're learning, and today's. Each answer has it as it is now.
const goalNow = async (more = {}) => ({ goal: pcsync.enabled || !words.on() ? null : await goal.status(), ...more })
// A chapter marked as read on AniList, wherever you did that, moves the goal on. Looked at while the goal is on screen or Anki Card
// Miner is open, twice a minute at most, and sooner when you come back to the window.
let followed = 0
async function followGoal(wait = 30000) {
  const id = !pcsync.enabled && words.on() && goal.following()
  if (!id || Date.now() - followed < wait) return
  followed = Date.now()
  const at = await anilist.mangaProgress(id, wait < 30000).catch(() => null) // not answering: next time
  if (at && goal.follow(id, at)) shareGoal().catch(() => {})
}
route('GET', '/api/goal/changed', async (req, res, q) => {
  if (q.get('back')) await followGoal(3000)
  else followGoal()
  send(res, 200, { changed: wordcheck.changed(), goal: goal.now() })
})
route('GET', '/api/goal', async (req, res) => send(res, 200, await goalNow()))
route('POST', /^\/api\/goal\/(set|stop|per-day|add|undo|know)$/, async (req, res, q, [what]) => {
  if (pcsync.enabled || !words.on()) return send(res, 403, { error: 'Only from Kotatsu on this PC, with Japanese learning on.' })
  const b = await readBody(req)
  const before = goal.which()
  const did = what === 'set' ? goal.set(b.id, b.part, b.title) : what === 'stop' ? goal.stop(b.id, b.part) : what === 'per-day' ? goal.setPerDay(b.count)
    : what === 'know' ? await goal.know(String(b.word), b.known === true, b.part ?? undefined) : what === 'add' ? await goal.add(Array.isArray(b.words) ? b.words.map(String) : undefined) : await goal[what]()
  // The count of the chapter it was done in, as the goal can have moved on with it.
  send(res, 200, await goalNow({ ...did, counts: before && Object.fromEntries([...new Set([before.part, b.part, ...Object.values(did?.from || {})])].filter(Boolean).map((part) => [part, words.totals(before.id, part)])) }))
  shareGoal().catch(() => {})
})
// Anki Card Miner shows the goal on top of its Library, and its button adds today's words through `add`, this same Kotatsu.
async function shareGoal() {
  if (!(await miner.isOpen())) return
  followGoal()
  const { goal: now } = await goalNow()
  const cover = now && (await anilist.mangaMedia(now.id).catch(() => null))?.cover
  await miner.shareGoal(now && { ...now, cover, add: `http://127.0.0.1:${port}/api/goal/add` })
}
route('GET', /^\/api\/miner-subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  send(res, 200, { japanese: found.cues?.ja || [], english: found.cues?.en || [] })
})

// A title's logo in English (TMDB), else the one metahub has. Pages ask for /api/logo/tt…; this sends them on.
route('GET', /^\/api\/logo\/(tt\d+)$/, async (req, res, q, [imdb]) => {
  const english = await Promise.race([recs.englishLogo(imdb, q.get('type')).catch(() => null), new Promise((r) => setTimeout(() => r(null), 4000))])
  res.writeHead(302, { Location: english || `https://images.metahub.space/logo/medium/${imdb}/img`, 'Cache-Control': 'max-age=86400' })
  res.end()
})

// An episode's picture when the usual one isn't there (media.still).
route('GET', /^\/api\/still\/(tt\d+)\/(\d+)\/(\d+)$/, async (req, res, q, [imdb, season, episode]) => {
  res.writeHead(302, { Location: await media.still(imdb, Number(season), Number(episode)), 'Cache-Control': 'max-age=3600' })
  res.end()
})

// Subtitles for a movie or show episode from OpenSubtitles (through Stremio's free service), for videos with none
// inside: Japanese, or English with ?lang=eng. The few whose release names are most like the video's file are fetched;
// the closest one is sent at once, and then each is lined up with the dialogue (server/subsync.js) and the one that fits
// best is used. Until that's settled the reply says syncing, and the player asks again.
const openSubs = new Map() // key:lang -> { first: Promise of cues, files: [cues], result: { cues, delay, ratio } | null, busy }
// Lined-up subtitles are kept for each video file, so opening it again has them at once (kept for six months).
const LINED = path.join(app.getPath('userData'), 'subs-lined')
fs.mkdirSync(LINED, { recursive: true })
try {
  for (const name of fs.readdirSync(LINED)) {
    const file = path.join(LINED, name)
    if (Date.now() - fs.statSync(file).mtimeMs > 180 * 86400000) fs.rmSync(file, { force: true })
  }
} catch { /* next time */ }
const linedFile = (found, id, lang) => path.join(LINED, crypto.createHash('sha1').update(`${id}|${found.fileName || found.title}|${found.size || 0}|${lang}`).digest('hex').slice(0, 24) + '.json')
route('GET', /^\/api\/opensubs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const meta = found.meta || {}
  const id = String(meta.videoId || meta.id || '')
  const type = meta.type === 'series' ? 'series' : 'movie'
  const lang = q.get('lang') === 'eng' ? 'eng' : 'jpn'
  if (!/^tt\d+(:\d+:\d+)?$/.test(id)) return send(res, 200, { cues: [] })
  const saved = `${key}:${lang}`
  if (!openSubs.has(saved)) {
    const entry = { files: [], result: null, busy: null, tries: 0, file: linedFile(found, id, lang) }
    try {
      const kept = JSON.parse(fs.readFileSync(entry.file, 'utf8'))
      if (kept.cues?.length) entry.result = { cues: kept.cues, delay: kept.delay || 0, ratio: kept.ratio || 1 }
    } catch { /* not lined up before */ }
    entry.first = entry.result ? Promise.resolve(entry.result.cues) : (async () => {
      const list = await fetch(`https://opensubtitles-v3.strem.io/subtitles/${type}/${id}.json`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json())
      const words = (t) => new Set(String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1))
      const mine = words(found.fileName || found.title)
      const score = (s) => [...words(`${s.movieReleaseName} ${s.subtitleFileName}`)].filter((w) => mine.has(w)).length
      const picks = (list.subtitles || []).filter((s) => s.lang === lang).sort((a, b) => score(b) - score(a)).slice(0, 5)
      const [texts, more] = await Promise.all([
        Promise.all(picks.map((s) => fetch(s.url, { signal: AbortSignal.timeout(15000) }).then((r) => r.text()).catch(() => ''))),
        subdlTexts(id, type, lang, score).catch(() => []),
      ])
      entry.files = [...texts, ...more].map((t) => player.parseSrt(t.replace(/^\uFEFF/, ''))).filter((cues) => cues.length > 20)
      // The first one was made for this very copy (the same release group, e.g. both YIFY): nearly always right as it is.
      const group = releaseGroup(found.fileName || '')
      const firstName = picks[texts.findIndex((t) => player.parseSrt(t.replace(/^\uFEFF/, '')).length > 20)]
      entry.sameCopy = Boolean(group && firstName && words(`${firstName.movieReleaseName} ${firstName.subtitleFileName}`).has(group))
      return entry.files[0] || []
    })().catch(() => { openSubs.delete(saved); return [] })
    openSubs.set(saved, entry)
  }
  const entry = openSubs.get(saved)
  const first = await entry.first
  if (!first.length || found.web) return send(res, 200, { cues: first })
  const done = () => ({ cues: entry.result.cues, lined: { delay: entry.result.delay, ratio: entry.result.ratio } })
  if (entry.result) return send(res, 200, done())
  if (!entry.busy) entry.busy = lineUp(key, found, entry, meta.name || found.title, lang).finally(() => { entry.busy = null })
  // A finished file is checked in a second or two: worth waiting for. A stream answers now and is asked again.
  if (found.done || found.mode === 'local') await Promise.race([entry.busy, new Promise((r) => setTimeout(r, 15000))])
  send(res, 200, entry.result ? done() : { cues: first, syncing: entry.tries < 60, sameCopy: entry.sameCopy })
})

// The group that made a release, from its file name: "Captain.Phillips.2013.1080p.BluRay.x264.YIFY.mp4" -> "yify",
// "Show.S01E01.1080p.WEB.h264-ETHEL.mkv" -> "ethel". Not a codec, size or source word.
const NOT_GROUP = /^(mp4|mkv|avi|m4v|webm|x264|x265|h264|h265|hevc|avc|aac\d*|ac3|dts|ddp?\d*|atmos|\d{3,4}p|web|webrip|dl|bluray|brrip|bdrip|hdtv|remux|10bit|hdr|dv|proper|repack|internal|\d+)$/i
function releaseGroup(fileName) {
  const parts = fileName.replace(/\.[a-z0-9]{2,4}$/i, '').split(/[^a-zA-Z0-9]+/).filter(Boolean)
  if (parts.length < 4) return null // "movie.mp4": no release name to go on
  for (let i = parts.length - 1; i >= Math.max(0, parts.length - 2); i--) if (!NOT_GROUP.test(parts[i]) && parts[i].length >= 2) return parts[i].toLowerCase()
  return null
}

// More subtitle files from SubDL, with your free SubDL key (Settings): often full English subtitles where OpenSubtitles
// has only a few, or none. The few whose release names are most like the video's file; each is a zip with the .srt in it.
async function subdlTexts(id, type, lang, score) {
  if (!settings.subdlKey) return []
  const [imdb, season, episode] = id.split(':')
  const query = new URLSearchParams({ api_key: settings.subdlKey, imdb_id: imdb, type: type === 'series' ? 'tv' : 'movie', languages: lang === 'eng' ? 'EN' : 'JA', subs_per_page: '30' })
  if (season) { query.set('season_number', season); query.set('episode_number', episode) }
  const reply = await fetch(`https://api.subdl.com/api/v1/subtitles?${query}`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json())
  if (!reply.status) { note(`SubDL: ${reply.error || 'no answer'}`); return [] }
  const named = (s) => ({ movieReleaseName: s.release_name, subtitleFileName: s.name })
  const picks = (reply.subtitles || []).filter((s) => !s.full_season || !season).sort((a, b) => score(named(b)) - score(named(a))).slice(0, 3)
  const texts = await Promise.all(picks.map(async (s) => {
    const zip = new Uint8Array(await fetch(`https://dl.subdl.com${s.url}`, { signal: AbortSignal.timeout(15000) }).then((r) => r.arrayBuffer()))
    const files = Object.entries(unzipSync(zip)).filter(([name]) => /\.srt$/i.test(name))
    // A zip with several episodes: the one named for this episode.
    const mark = season ? new RegExp(`s0*${season}[ ._-]?e0*${episode}(?!\\d)|\\b0*${season}x0*${episode}(?!\\d)`, 'i') : null
    const file = (mark && files.find(([name]) => mark.test(name))) || files[0]
    return file ? new TextDecoder().decode(file[1]) : ''
  }).map((p) => p.catch(() => '')))
  return texts
}

// One go at lining a video's subtitle files up with its audio. While it's still downloading, only stretches already
// on the PC are read; with too few of those yet it's left for the next ask.
async function lineUp(key, found, entry, name, lang) {
  entry.tries++
  const probed = probes.has(key) ? await probes.get(key).catch(() => null) : null
  const duration = probed?.duration
  if (!(duration > 120)) return
  let starts = subsync.stretches(duration)
  const whole = found.done || found.mode === 'local'
  // While streaming, only stretches already downloaded are read: fetching them first was tried (to check before the film
  // starts) and a fresh Captain Phillips stream had 197 MB after three minutes, people sending the parts being played.
  if (whole) starts = starts.filter((s, i) => i % 2 === 1 || starts.length === 1) // eight is plenty
  else {
    const there = await torrents.have(key, starts.map((s) => [s / duration - 0.01, (s + subsync.STRETCH) / duration + 0.01]))
    starts = starts.filter((s, i) => there[i])
    const half = duration / 2
    // Both halves of the video are needed, and eight stretches, before it can be judged (fewer can't tell a real fit
    // from a lucky one, see subsync.fit).
    if (starts.length < 8 || !starts.some((s) => s < half) || !starts.some((s) => s >= half)) return
  }
  const track = await subsync.speechTrack(inputFor(found), duration, starts)
  const fits = entry.files.map((cues) => ({ cues, ...subsync.fit(track, cues) }))
  const best = [...fits].sort((a, b) => b.score - a.score)[0]
  if (!best || !best.sure) return
  const which = fits.indexOf(best)
  const sped = best.ratio !== 1 ? `, speed ${best.ratio > 1 ? 'slowed' : 'quickened'} ${(Math.abs(1 - best.ratio) * 100).toFixed(1)}%` : ''
  note(`${name}: ${lang} subtitles from file ${which + 1} of ${fits.length}, ${best.delay || best.ratio !== 1 ? `moved ${best.delay >= 0 ? 'later' : 'earlier'} by ${Math.abs(best.delay)} s${sped}` : 'left as they were'}`
    + ` (read ${track.read} stretches; best ${best.found} s at ${best.foundRatio.toFixed(4)}, halves ${best.halves.join('/')}, stands out ${best.z.toFixed(1)}, ${best.score.toFixed(3)} vs ${best.atZero.toFixed(3)})`)
  entry.result = { cues: subsync.apply(best.cues, best), delay: best.delay, ratio: best.ratio }
  try { fs.writeFileSync(entry.file, JSON.stringify({ at: Date.now(), ...entry.result })) } catch { /* lined up again next time */ }
}

route('POST', '/api/now', async (req, res) => {
  const body = await readBody(req)
  const found = torrents.get(body.key)
  if (!found) return send(res, 200, { connected: false, messages: [] })
  if (body.shift !== undefined) found.subShift = Number(body.shift) || 0
  const meta = found.meta || {}
  if (meta.private) return send(res, 200, { connected: false, messages: [] })
  const info = probes.has(body.key) ? await probes.get(body.key).catch(() => null) : null
  discord.watching({ name: meta.name || found.title, episode: meta.episode, season: meta.season, kind: meta.type || found.kind, poster: meta.poster,
    position: Number(body.currentTime) || 0, duration: info?.duration || 0, paused: Boolean(body.paused) })
  const reply = await miner.status(miner.playing(found, Number(body.currentTime) || 0, Boolean(body.paused)))
  // A Jimaku key saved here goes to Anki Card Miner too (once it's open).
  if (reply.connected && settings.jimakuKey && settings.jimakuShared !== settings.jimakuKey) {
    if (await miner.shareJimaku(settings.jimakuKey)) { settings.jimakuShared = settings.jimakuKey; saveSettings() }
  }
  send(res, 200, reply)
})

route('POST', '/api/save-line', async (req, res) => {
  const body = await readBody(req)
  const found = job(body.key)
  if (body.shift !== undefined) found.subShift = Number(body.shift) || 0
  // The phone's player sends the lines it has (Kotatsu's page player sends them as it goes, to /api/player-subs).
  if (Array.isArray(body.cues?.ja)) found.cues = { ja: body.cues.ja, en: Array.isArray(body.cues.en) ? body.cues.en : [] }
  const now = miner.playing(found, Number(body.currentTime) || 0, Boolean(body.paused))
  if (pcsync.enabled) {
    if (!found.cues?.ja?.length) return send(res, 200, { error: 'No Japanese subtitles found for this episode.' })
    const cue = miner.lineAt(found.cues.ja, now.currentTime)
    if (!cue) return send(res, 200, { error: "Nobody is talking right now, so there's no line to save." })
    if (!settings.pcLink) return send(res, 200, { error: "Link this phone with Kotatsu on your PC (Settings) to save lines: your PC's Anki Card Miner makes the cards." })
    return send(res, 200, pcsync.queueLine(found, now, cue))
  }
  const reply = await miner.saveLine(now)
  if (!reply.closed || found.meta?.private) return send(res, 200, reply)
  // Anki Card Miner isn't open: the line waits, and is added when it next opens.
  send(res, 200, await miner.queueLine(found, now, inputFor(found), await probeFor(found).catch(() => null)))
})

// Japanese subtitles from Anki Card Miner (beside the file, or Jimaku) when the file has none inside.
route('GET', /^\/api\/japanese\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  if (!found.done) return send(res, 200, { error: 'not downloaded' })
  const reply = await miner.japanese(miner.playing(found, 0, true))
  send(res, 200, reply.srt ? { cues: player.parseSrt(reply.srt) } : { error: reply.error })
})

// ----- Anime -----

route('GET', '/api/anime/home', async (req, res) => {
  const [list, trending, season] = await Promise.all([
    anilist.myList().catch(() => null),
    anilist.browse({ sort: 'TRENDING_DESC' }).catch(() => []),
    anilist.browse({ sort: 'TRENDING_DESC', ...anilist.thisSeason() }).catch(() => []),
  ])
  const disk = anime.onDisk()
  // The shows on your PC, with their AniList details.
  const known = new Map((list || []).map((m) => [String(m.id), m]))
  const missing = Object.keys(disk).filter((id) => !known.has(id))
  for (const m of await anilist.byIds(missing).catch(() => [])) known.set(String(m.id), m)
  const library = Object.keys(disk).map((id) => known.get(id)).filter(Boolean)
  send(res, 200, {
    account: anilist.account(), list, trending, season, library, hiddenNext: settings.hiddenNext || {},
    onDisk: Object.fromEntries(Object.entries(disk).map(([id, eps]) => [id, Object.keys(eps).map(Number)])),
  })
})

// The × on an Up next card: hides that show until its next episode after this one.
route('POST', '/api/anime/hide-next', async (req, res) => {
  const b = await readBody(req)
  settings.hiddenNext = { ...settings.hiddenNext, [Number(b.id)]: Number(b.episode) }
  saveSettings()
  send(res, 200, { ok: true })
})

route('GET', '/api/anime/browse', async (req, res, q) => {
  send(res, 200, await anilist.browse({ search: q.get('search'), ...filtersOf(q) }))
})

route('GET', /^\/api\/anime\/(\d+)$/, async (req, res, q, [id]) => {
  const [m, zip] = await Promise.all([anilist.media(id), anime.aniZip(Number(id))])
  const disk = anime.onDisk()[id] || {}
  send(res, 200, { ...m, kitsu: zip.kitsu, episodeList: anime.episodeList(m, zip), onDisk: Object.keys(disk).map(Number) })
})

route('POST', /^\/api\/anime\/(\d+)\/list$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  send(res, 200, await anilist.save(Number(id), { status: b.status || undefined, progress: b.progress ?? undefined }))
})

route('POST', /^\/api\/anime\/(\d+)\/list\/remove$/, async (req, res, q, [id]) => send(res, 200, await anilist.remove(Number(id))))

route('GET', '/api/anime/streams',async (req, res, q) => {
  const zip = await anime.aniZip(Number(q.get('id')))
  if (!zip.kitsu) return send(res, 200, { streams: [], best: null })
  const list = await media.streams('series', `kitsu:${zip.kitsu}:${Number(q.get('episode'))}`)
  const english = q.get('audio') === 'en'
  send(res, 200, { streams: media.rankStreams(list, { english }), best: pickBest(list, { english }) })
})

// Season packs: torrents holding many episodes. Torrentio names the pack and the file inside separately, so a pack is
// a source whose torrent name isn't just the episode's file name.
const plainName = (s) => s.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').replace(/[^a-z0-9]/g, '')
// A file whose name starts with the release's is that same release: YTS names its files "<release>.x264.AAC5.1-[YTS.MX]",
// and every YTS copy once counted as a pack, so Play passed over a 90-seeder for a 16-seeder (Last Breath, 2026-12-04).
// A season pack ("Show S01 1080p") never matches its episodes' files ("Show.S01E05.1080p...").
const isPack = (s) => {
  if (!s.filename) return false
  const release = plainName(s.release || '')
  const file = plainName(s.filename)
  return !(release && (file.startsWith(release) || release.startsWith(file)))
}

route('GET', '/api/anime/packs', async (req, res, q) => {
  const id = Number(q.get('id'))
  const zip = await anime.aniZip(id)
  if (!zip.kitsu) return send(res, 200, { packs: [], best: null })
  const all = await media.streams('series', `kitsu:${zip.kitsu}:1`)
  const english = q.get('audio') === 'en'
  const packs = all.filter(isPack)
  send(res, 200, { packs: media.rankStreams(packs, { english }), best: media.bestStream(packs, { english }) })
})

// Downloads every episode of the season that isn't on your PC yet, all from the one pack you picked.
route('POST', /^\/api\/anime\/(\d+)\/download-season$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  if (!/^[0-9a-f]{40}$/.test(b.infoHash || '')) return send(res, 400, { error: 'Missing pack' })
  const [m, zip] = await Promise.all([anilist.media(id), anime.aniZip(Number(id))])
  const disk = anime.onDisk()[id] || {}
  const queued = []
  const missing = []
  const elsewhere = []
  const episodes = anime.episodeList(m, zip)
  const metaFor = (e) => ({
    id: `al${m.id}`, type: 'anime', kind: 'anime', anilistId: m.id, name: m.name, poster: m.poster, background: m.background || m.poster,
    episodes: m.episodes, videoId: `al${m.id}:${e.episode}`, season: null, episode: e.episode, episodeName: e.name,
  })
  const queue = (stream, e) => torrents.open({ ...stream, title: m.name, kind: 'anime', mode: 'download', meta: metaFor(e) })
  const others = new Map() // episode -> that episode's sources, for the fallback
  let first = null
  // A long show (Black Clover has 170 episodes) is looked up a few episodes at a time, not one by one.
  const wanted = episodes.filter((e) => !disk[e.episode])
  const lists = await inTurns(wanted, 4, (e) => streamsTried('series', `kitsu:${zip.kitsu}:${e.episode}`))
  for (const [i, e] of wanted.entries()) {
    const list = lists[i]
    others.set(e.episode, list)
    const found = list.find((s) => s.infoHash === b.infoHash)
    if (!found) {
      missing.push(e)
      continue
    }
    const job = queue(found, e)
    first ||= job
    queued.push(e.episode)
  }
  // Torrentio doesn't always list a pack for every episode in it: look inside the pack for those episodes' files.
  if (missing.length && first) {
    const ready = await Promise.race([first.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 30000))]).catch(() => false)
    const files = ready ? await torrents.filesIn(b.infoHash, b.trackers || []).catch(() => []) : []
    for (const e of [...missing]) {
      const n = e.episode
      const at = animeEpisodeInPack(files, n)
      if (at < 0) continue
      queue({ infoHash: b.infoHash, fileIdx: at, trackers: b.trackers || [] }, e)
      queued.push(n)
      missing.splice(missing.indexOf(e), 1)
    }
  }
  // Still missing: the best separate source for each.
  for (const e of missing) {
    const best = media.bestStream(others.get(e.episode) || [], { english: Boolean(b.english) })
    if (!best) continue
    queue(best, e)
    queued.push(e.episode)
    elsewhere.push(e.episode)
  }
  const notFound = missing.map((e) => e.episode).filter((n) => !elsewhere.includes(n))
  send(res, 200, { queued: queued.sort((x, y) => x - y), elsewhere, missing: notFound })
})

// An episode that's already on your PC.
// Where an episode on your PC is (for "On your PC": File Explorer opens with it picked out).
route('GET', /^\/api\/anime\/(\d+)\/file\/(\d+)$/, async (req, res, q, [id, episode]) => {
  const filePath = anime.fileFor(Number(id), Number(episode))
  send(res, filePath ? 200 : 404, filePath ? { path: filePath } : { error: "That episode isn't on your PC any more." })
})

route('POST', '/api/anime/open-local', async (req, res) => {
  const b = await readBody(req)
  const filePath = anime.fileFor(Number(b.meta?.anilistId), Number(b.meta?.episode))
  if (!filePath) {
    const loading = downloadingNow(b.meta?.videoId || `al${b.meta?.anilistId}:${b.meta?.episode}`)
    if (loading) { readyAhead({ meta: b.meta || {}, infoHash: loading.infoHash, playing: loading.key }); return send(res, 200, { key: loading.key }) }
    const pc = await pcCopy('/api/anime/open-local', { meta: b.meta || {} })
    if (pc) return send(res, 200, pc)
    return send(res, 404, { error: "That episode isn't on your PC any more." })
  }
  const opened = torrents.openLocal({ filePath, title: String(b.meta.name || ''), kind: 'anime', meta: b.meta, forPhone: Boolean(b.forPhone) })
  readyAhead({ meta: b.meta || {}, infoHash: fromDownload(filePath)?.infoHash || null, fileName: path.basename(filePath) })
  send(res, 200, { key: opened.key })
})

route('GET', '/api/anilist/account', async (req, res) => {
  const episodes = Object.values(anime.onDisk()).reduce((n, eps) => n + Object.keys(eps).length, 0)
  send(res, 200, { ...anilist.account(), seanime: anime.seanimeFound(), libraryEpisodes: episodes })
})

route('POST', '/api/anilist/token', async (req, res) => {
  const b = await readBody(req)
  if (typeof b.token !== 'string' || b.token.length < 20) return send(res, 400, { error: 'No login came back from AniList.' })
  send(res, 200, await anilist.useToken(b.token))
})

route('POST', '/api/anilist/client-id', async (req, res) => {
  const b = await readBody(req)
  settings.anilistClientId = String(b.clientId || '').replace(/\D/g, '')
  saveSettings()
  send(res, 200, { clientId: settings.anilistClientId })
})

route('POST', '/api/anilist/logout', async (req, res) => {
  anilist.logOut()
  send(res, 200, anilist.account())
})

route('POST', '/api/seanime/import', async (req, res) => {
  const b = await readBody(req)
  const result = await anime.importSeanime(Boolean(b.useLogin))
  let account = anilist.account()
  if (result.token) account = await anilist.useToken(result.token)
  send(res, 200, { added: result.added, total: result.total, account })
})

// ----- Manga -----

// What kind each AniList title is (manga, manhwa, webtoon, light novel; TV, movie, OVA...), for the kind pills and
// Planning: ?manga=1,2&anime=3,4 -> { manga: { id: { country, format, strip } }, anime: { id: { format } } }.
route('GET', '/api/kinds', async (req, res, q) => {
  const ids = (k) => [...new Set(String(q.get(k) || '').split(',').filter((id) => /^\d{1,9}$/.test(id)))].slice(0, 200)
  const chunks = (list) => Array.from({ length: Math.ceil(list.length / 50) }, (_, i) => list.slice(i * 50, i * 50 + 50))
  const [manga, anime] = await Promise.all([
    Promise.all(chunks(ids('manga')).map((c) => anilist.mangaByIds(c).catch(() => []))),
    Promise.all(chunks(ids('anime')).map((c) => anilist.byIds(c).catch(() => []))),
  ])
  send(res, 200, {
    manga: Object.fromEntries(manga.flat().map((m) => [m.id, { country: m.country, format: m.format, strip: m.strip }])),
    anime: Object.fromEntries(anime.flat().map((m) => [m.id, { format: m.format }])),
  })
})

route('GET', '/api/manga/home', async (req, res) => {
  const [list, trending, popular] = await Promise.all([
    anilist.myMangaList().catch(() => null),
    anilist.browseManga({ sort: 'TRENDING_DESC' }).catch(() => []),
    anilist.browseManga({ sort: 'TRENDING_DESC', country: 'KR' }).catch(() => []),
  ])
  const ids = manga.libraryIds()
  const known = new Map((list || []).map((m) => [String(m.id), m]))
  for (const m of await anilist.mangaByIds(ids.filter((id) => !known.has(id))).catch(() => [])) known.set(String(m.id), m)
  const chaptersOnPC = (id) => [...new Set([...Object.keys(manga.downloaded(id)), ...Object.keys(manga.downloaded(manga.keyFor(id, true)))])].map(Number)
  send(res, 200, {
    account: anilist.account(), list, trending, popular,
    library: ids.map((id) => known.get(id)).filter(Boolean),
    downloaded: Object.fromEntries(ids.map((id) => [id, chaptersOnPC(id)])),
  })
})

route('GET', '/api/manga/browse', async (req, res, q) => {
  send(res, 200, await anilist.browseManga({ search: q.get('search'), ...filtersOf(q) }))
})

// One manga: AniList details, which source has it, and its chapters.
// ?lang=ja: the Japanese chapters (raws), matched and downloaded separately from the English ones.
// Japanese from your volumes (when no chapter site has the manga, or you picked Volumes): the volumes are split
// into chapters, so the page looks the same as any other.
function volumesView(id) {
  const split = rawsplit.chaptersOf(id)
  const volumeList = Object.keys(raws.downloaded(id)).map(Number)
  const onPC = volumeList.length
  if (onPC && !rawsplit.busy(id) && rawsplit.needsSplit(id)) rawsplit.splitAll(id).catch(() => {})
  const chapterList = Object.keys(split).map(Number).sort((a, b) => a - b).map((n) => ({ id: `vol-${n}`, number: n, title: `Chapter ${n}`, volume: split[n].volume }))
  return { chapterList, downloaded: chapterList.map((c) => c.number), volumesOnPC: onPC, volumeList, nextVolume: raws.nextInBundle(id), splitting: rawsplit.busy(id) || raws.splitting.has(String(id)) }
}
// Progress of splitting (and of unpacking an all-in-one download first), for the card on the manga page.
route('GET', /^\/api\/raws\/(\d+)\/split$/, async (req, res, q, [id]) => {
  send(res, 200, { ...rawsplit.status(id), unpacking: raws.splitting.has(id) })
})

route('GET', /^\/api\/manga\/(\d+)$/, async (req, res, q, [id]) => {
  const ja = q.get('lang') === 'ja'
  const m = await anilist.mangaMedia(id)
  // Light novels are read from EPUB volumes (see novels.js), not from the manga chapter sites.
  if (m.format === 'NOVEL') return send(res, 200, { ...m, novel: true, lang: 'en', source: null, sources: [], chapterList: [], downloaded: [], shelf: novels.shelf(id) })
  if (ja && q.get('source') === 'volumes') manga.setMatch(manga.keyFor(id, true), 'volumes', 'volumes', 'Your volumes')
  else if (ja && q.get('source') && usesVolumes(id)) manga.forgetMatch(manga.keyFor(id, true))
  let found = ja && usesVolumes(id) ? null : await manga.match(m, q.get('source') || undefined, ja).catch(() => null)
  if (ja && (!found || usesVolumes(id))) {
    return send(res, 200, {
      ...m, lang: 'ja', volumesMode: true, ...volumesView(id),
      source: { source: 'volumes', title: (() => { const n = Object.keys(raws.downloaded(id)).length; return `${n} volume${n === 1 ? '' : 's'} on your PC` })() },
      sources: [...manga.JAPANESE.map((key) => ({ key, name: manga.SOURCES[key].name })), { key: 'volumes', name: 'Volumes (Nyaa)' }],
      chaptersProblem: null, noChapterSite: !found,
    })
  }
  let chapters = await manga.chapters(found).catch((error) => ({ error: error.message }))
  // Its site has no chapters for it (or didn't answer): the other sites are tried, unless you picked this one yourself.
  if (!q.get('source') && (!Array.isArray(chapters) || !chapters.length)) {
    const other = await manga.anotherSite(m, ja, async (f) => { const list = await manga.chapters(f); return list.length ? list : null })
    if (other) ({ found, result: chapters } = other)
  }
  send(res, 200, {
    ...m, lang: ja ? 'ja' : 'en',
    source: found, sources: [...(ja ? manga.JAPANESE : manga.ENGLISH).map((key) => ({ key, name: manga.SOURCES[key].name })), ...(ja ? [{ key: 'volumes', name: 'Volumes (Nyaa)' }] : [])],
    // Sources sometimes list a chapter twice (an extra or a re-upload); one of each number is kept.
    chapterList: Array.isArray(chapters) ? [...new Map(chapters.map((c) => [c.number, c]).reverse()).values()].sort((a, b) => a.number - b.number) : [],
    chaptersProblem: chapters.error || null,
    downloaded: Object.keys(manga.downloaded(manga.keyFor(id, ja))).map(Number),
  })
})

// ----- Web novels (chapter by chapter from novel sites, found by name) -----

route('GET', '/api/webnovels/search', async (req, res, q) => {
  const words = String(q.get('q') || '').trim().slice(0, 100)
  send(res, 200, words.length < 2 ? [] : await webnovels.search(words))
})
route('GET', '/api/webnovels/popular', async (req, res, q) => send(res, 200, await webnovels.popular(q.get('page'), { genre: q.get('genre'), status: q.get('status'), sort: q.get('sort') })))
route('GET', '/api/webnovels/book',async (req, res, q) => send(res, 200, await webnovels.book(q.get('id'))))
route('GET', '/api/webnovels/chapter', async (req, res, q) => {
  send(res, 200, await webnovels.chapter(q.get('id'), Math.max(1, Number(q.get('n')) || 1)))
})
// The novel a manga or manhwa came from (its page offers "Read the novel").
route('GET', '/api/webnovels/of', async (req, res, q) => {
  send(res, 200, { novel: await webnovels.novelOf(q.getAll('name').map((n) => String(n).slice(0, 100)).slice(0, 3)) })
})

// ----- Light novels (EPUB volumes from Nyaa) -----

route('GET', /^\/api\/novels\/(\d+)\/shelf$/, async (req, res, q, [id]) => send(res, 200, { shelf: novels.shelf(id) }))
route('GET', /^\/api\/novels\/(\d+)\/packs$/, async (req, res, q, [id]) => {
  send(res, 200, { packs: await novels.search(await anilist.mangaMedia(id)) })
})
route('GET', '/api/novels/volumes', async (req, res, q) => {
  const hash = String(q.get('hash') || '').toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(hash)) return send(res, 400, { error: 'Unknown pack' })
  send(res, 200, await novels.contents(hash, q.get('title') || ''))
})
route('POST', /^\/api\/novels\/(\d+)\/download$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  if (!/^[0-9a-f]{40}$/i.test(b.infoHash || '') || !Array.isArray(b.volumes)) return send(res, 400, { error: 'Unknown pack' })
  const m = await anilist.mangaMedia(id)
  const have = new Set(Object.keys(novels.downloaded(id)).map(Number))
  const queued = b.volumes.filter((v) => Number.isFinite(Number(v.volume)) && Number.isInteger(Number(v.idx)) && !have.has(Number(v.volume)))
  for (const v of queued) novels.download(m, String(b.infoHash).toLowerCase(), { volume: Number(v.volume), idx: Number(v.idx) })
  send(res, 200, { queued: queued.map((v) => Number(v.volume)) })
})
route('GET', /^\/api\/novels\/(\d+)\/chapter$/, async (req, res, q, [id]) => {
  try {
    send(res, 200, novels.chapter(id, Number(q.get('volume')), Number(q.get('chapter')) || 0))
  } catch (error) {
    send(res, 404, { error: error.message })
  }
})
route('GET', /^\/api\/novels\/(\d+)\/image$/, async (req, res, q, [id]) => {
  const found = novels.image(id, Number(q.get('volume')), String(q.get('p') || ''))
  if (!found) return send(res, 404, { error: 'Not found' })
  res.writeHead(200, { 'Content-Type': found.type, 'Cache-Control': 'max-age=86400' })
  res.end(found.data)
})

route('GET', '/api/manga/search', async (req, res, q) => {
  if (!manga.SOURCES[q.get('source')]) return send(res, 400, { error: 'Unknown source' })
  send(res, 200, await manga.search(q.get('source'), q.get('q') || ''))
})

route('POST', /^\/api\/manga\/(\d+)\/source$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  if (!manga.SOURCES[b.source] || !b.id) return send(res, 400, { error: 'Unknown source' })
  send(res, 200, manga.setMatch(manga.keyFor(id, Boolean(manga.SOURCES[b.source].japanese)), b.source, String(b.id), String(b.title || '')))
})

// The pages of one chapter: from your PC when downloaded, else through Kotatsu from the source.
route('GET', /^\/api\/manga\/(\d+)\/pages$/, async (req, res, q, [id]) => {
  const found = await chapterPages(id, Number(q.get('chapter')), q.get('lang') === 'ja')
  if (!found) return send(res, 404, { error: 'none of the manga sites could open it right now. Try again in a little while.' })
  if (found.files) return send(res, 200, { pages: found.files.map((f) => `/api/${found.volume ? 'raws' : 'manga'}/file?p=${encodeURIComponent(f)}`), local: true })
  send(res, 200, { pages: found.urls.map((u) => `/api/manga/image?s=${found.source.source}&u=${encodeURIComponent(u)}`), local: false, source: found.source })
})

// Which volumes can be counted from a word list, whatever language is open (wordlists.js), and which Japanese
// chapters can be read: { off, parts: ['v1', ...], chapters: [{ number, volume }] }.
route('GET', /^\/api\/manga\/(\d+)\/wordlists$/, async (req, res, q, [id]) => {
  if (pcsync.enabled || !words.on()) return send(res, 200, { off: true, parts: [], chapters: [] })
  send(res, 200, { off: false, parts: Object.keys(await wordlists.parts(id).catch(() => ({}))), chapters: await readableChapters(id) })
})

// The words of a Japanese chapter (mangawords.js), once Count words is pressed: asked again and again until it's counted, and
// each ask says how far it has got. Once counted, the /api/words requests work for it as they do for an episode.
route('POST', /^\/api\/manga\/(\d+)\/words$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  const chapter = partOf(b.chapter ?? NaN)
  if (!(chapter >= 0 || isVolume(chapter)) || b.lang !== 'ja') return send(res, 400, { error: 'Only Japanese chapters can be counted.' })
  if (pcsync.enabled) return send(res, 200, { reply: { ...NO_WORDS, off: true } })
  const gone = new AbortController()
  res.on('close', () => gone.abort())
  const answer = await mangawords.ask(id, chapter, { seen: String(b.seen || ''), gone: gone.signal })
  if (!gone.signal.aborted) send(res, 200, answer.reply ? { reply: withOpen({ ...answer.reply, count: words.shown(id, answer.reply.count) }) } : answer)
})
route('POST', /^\/api\/manga\/(\d+)\/words\/stop$/, async (req, res, q, [id]) => {
  mangawords.stopCount(id, (await readBody(req)).chapter)
  send(res, 200, { ok: true })
})

// The grammar of a Japanese chapter (grammar.js), each answer as it is now.
route('GET', /^\/api\/manga\/(\d+)\/grammar\/(\d+(?:\.\d+)?)$/, async (req, res, q, [id, chapter]) => send(res, 200, pcsync.enabled ? { state: 'none' } : grammar.list(id, chapter)))
route('GET', /^\/api\/manga\/(\d+)\/grammar\/(\d+(?:\.\d+)?)\/picture\/(\d+)$/, async (req, res, q, [id, chapter, n]) => {
  const picture = pcsync.enabled || !words.on() ? null : await grammar.picture(id, chapter, n).catch(() => null)
  if (!picture) return send(res, 404, { error: 'No picture.' })
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' })
  res.end(picture)
})
route('POST', /^\/api\/manga\/(\d+)\/grammar\/(\d+(?:\.\d+)?)\/(find|add|add-one|undo|take-back|know|forget)$/, async (req, res, q, [id, chapter, what]) => {
  if (pcsync.enabled || !words.on() || !ownPage(req)) return send(res, 403, { error: 'Only from Kotatsu on this PC, with Japanese learning on.' })
  const b = await readBody(req)
  const key = String(b.key || '')
  const title = String(b.title || '')
  const did = what === 'find' ? grammar.find(id, Number(chapter), title, true) : what === 'add' ? await grammar.add(id, chapter, (Array.isArray(b.keys) ? b.keys : []).map(String), title, true)
    : what === 'add-one' ? await grammar.add(id, chapter, [key], title, false) : what === 'know' || what === 'forget' ? await grammar.know(key, what === 'know') : await grammar.undo(what === 'undo' ? '' : key)
  send(res, 200, { ...did, now: grammar.list(id, chapter) })
})

// Each volume's own cover, from MangaDex, for the row of volumes: { 1: address, ... }.
route('GET', /^\/api\/manga\/(\d+)\/covers$/, async (req, res, q, [id]) => {
  const found = await manga.covers(await anilist.mangaMedia(id))
  send(res, 200, Object.fromEntries(Object.entries(found).map(([v, u]) => [v, `/api/manga/image?s=mangadex&u=${encodeURIComponent(u)}`])))
})

route('GET', '/api/manga/image', async (req, res, q) => {
  const { type, data } = await manga.image(q.get('s'), q.get('u'))
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=86400' })
  res.end(data)
})

route('GET', '/api/manga/file', async (req, res, q) => {
  const file = q.get('p') || ''
  if (!manga.isLibraryFile(file) || !fs.existsSync(file)) return send(res, 404, { error: 'Not found' })
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'image/jpeg', 'Cache-Control': 'max-age=86400' })
  fs.createReadStream(file).pipe(res)
})

route('POST', /^\/api\/manga\/(\d+)\/download$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  const ja = b.lang === 'ja'
  const m = await anilist.mangaMedia(id)
  const found = await manga.match(m, undefined, ja)
  if (!found) return send(res, 404, { error: 'No source has this manga.' })
  const have = new Set(Object.keys(manga.downloaded(manga.keyFor(id, ja))).map(Number))
  const wanted = new Set((b.chapters || []).map(Number))
  const queued = (await manga.chapters(found)).filter((c) => wanted.has(c.number) && !have.has(c.number))
  for (const c of queued) manga.download(m, found, c, ja)
  send(res, 200, { queued: queued.map((c) => c.number) })
})

// ----- Japanese manga (raws, by volume, from Nyaa) -----

route('GET', /^\/api\/raws\/(\d+)\/packs$/, async (req, res, q, [id]) => {
  const m = await anilist.mangaMedia(id)
  send(res, 200, { packs: await raws.search(m), downloaded: Object.keys(raws.downloaded(id)).map(Number) })
})

route('GET', '/api/raws/files', async (req, res, q) => {
  const hash = q.get('hash') || ''
  if (!/^[0-9a-f]{40}$/.test(hash)) return send(res, 400, { error: 'Missing pack' })
  send(res, 200, { files: await torrents.filesIn(hash, [], 'manga') })
})

route('GET', '/api/raws/volumes', async (req, res, q) => {
  const hash = q.get('hash') || ''
  if (!/^[0-9a-f]{40}$/.test(hash)) return send(res, 400, { error: 'Missing pack' })
  send(res, 200, await raws.contents(hash, q.get('title') || ''))
})

route('POST', /^\/api\/raws\/(\d+)\/download$/, async (req, res, q, [id]) => {
  const b = await readBody(req)
  if (!/^[0-9a-f]{40}$/.test(b.infoHash || '')) return send(res, 400, { error: 'Missing pack' })
  const m = await anilist.mangaMedia(id)
  // An all-in-one pack is downloaded whole and split into volumes afterwards.
  if (b.bundle) {
    const idx = b.bundle.idx === 'all' ? 'all' : Number(b.bundle.idx)
    raws.download(m, b.infoHash, { bundle: true, idx, range: b.bundle.range || null })
    return send(res, 200, { queued: ['all'] })
  }
  const have = raws.downloaded(id)
  const valid = (v) => (Number.isInteger(v.idx) || v.idx === 'all') && Number.isInteger(Number(v.volume))
  const queued = (b.volumes || []).filter((v) => valid(v) && !have[v.volume])
  for (const v of queued) raws.download(m, b.infoHash, { volume: Number(v.volume), idx: v.idx })
  send(res, 200, { queued: queued.map((v) => v.volume) })
})

// The next volume from an all-in-one download. The page's card shows how it's going.
route('POST', /^\/api\/raws\/(\d+)\/next$/, async (req, res, q, [id]) => {
  raws.addNext(id).catch((error) => note(`couldn't take a volume of manga ${id} out of its download: ${error.message}`))
  send(res, 200, { ok: true })
})
// Your first volume of a manga: its Japanese tab shows your volumes from now on. Its other sources are still in the list there.
raws.onRegistered((id) => {
  if (Object.keys(raws.downloaded(id)).length === 1 && !usesVolumes(id)) manga.setMatch(manga.keyFor(id, true), 'volumes', 'volumes', 'Your volumes')
})

// Japanese volumes on your PC, and whether an all-in-one download is still being split up.
route('GET', /^\/api\/raws\/(\d+)\/shelf$/, async (req, res, q, [id]) => {
  send(res, 200, { downloaded: Object.keys(raws.downloaded(id)).map(Number).sort((a, b) => a - b), splitting: raws.splitting.has(id) })
})

route('GET', /^\/api\/raws\/(\d+)\/pages$/, async (req, res, q, [id]) => {
  const files = await raws.pages(id, Number(q.get('volume')))
  send(res, 200, { pages: files.map((f) => `/api/raws/file?p=${encodeURIComponent(f)}`), local: true })
})

route('GET', '/api/raws/file', async (req, res, q) => {
  const file = q.get('p') || ''
  if (!raws.isPageFile(file) || !fs.existsSync(file)) return send(res, 404, { error: 'Not found' })
  const ext = path.extname(file).toLowerCase()
  res.writeHead(200, { 'Content-Type': ext === '.avif' ? 'image/avif' : TYPES[ext] || 'image/jpeg', 'Cache-Control': 'max-age=86400' })
  fs.createReadStream(file).pipe(res)
})

// ----- Head start -----
// A movie, episode or anime episode you're likely to play next: find its best source and start meeting the people
// sharing it, in memory only. Pressing Play then starts much sooner.
route('POST', '/api/warm', async (req, res) => {
  const b = await readBody(req)
  send(res, 200, { ok: true })
  try {
    if (b.stream?.infoHash) return torrents.warm(b.stream.infoHash, b.stream.trackers)
    let list = []
    if (b.anilistId) {
      if (anime.fileFor(Number(b.anilistId), Number(b.episode))) return // on your PC already
      const zip = await anime.aniZip(Number(b.anilistId))
      if (zip.kitsu) list = await media.streams('series', `kitsu:${zip.kitsu}:${Number(b.episode)}`)
    } else if (b.type && b.id) list = await media.streams(b.type, b.id)
    // Ranked the way Play ranks them, so what's warmed up is what Play takes.
    const m = b.id && !b.anilistId ? await Promise.race([media.meta(b.type, String(b.id).split(':')[0]).catch(() => null), new Promise((r) => setTimeout(r, 1500))]) : null
    warmTop(list, { country: m?.country || '', episode: !b.anilistId && b.type === 'series' })
  } catch { /* only a head start */ }
})

// ----- Where you're up to -----

// Watched once the end credits start (the player sends where they start, when the file's chapters, introdb or
// AniSkip know). Otherwise near the end: anime a little earlier (long credits and preview), and shows and movies
// also with only a few minutes left, since some end on long credits (The Mandalorian's run 5+ minutes).
function watchedEnough(b) {
  const position = Number(b.position), duration = Number(b.duration)
  if (!(duration > 0)) return false
  if (String(b.type).startsWith('manga')) return position / duration > 0.92
  const credits = Number(b.credits)
  if (credits > duration * 0.5 && position >= credits - 2) return true
  const left = duration - position
  if (b.type === 'anime') return position / duration > 0.85
  // Shows: the last 8 minutes are often credits and a preview of the next episode (K-dramas, Netflix shows).
  return position / duration > 0.92 || (position / duration > 0.8 && left <= (b.type === 'movie' ? 12 : 8) * 60)
}

route('GET', '/api/progress', async (req, res) => {
  // Episodes saved as part-way through before the few-minutes-left rule, now counted as watched.
  for (const p of Object.values(progress)) {
    if (!p.finished && (p.type === 'series' || p.type === 'movie') && watchedEnough(p)) { p.finished = true; p.next = undefined }
  }
  // Finished episodes saved before Kotatsu noted what comes next get it worked out once now.
  const missing = Object.values(progress).filter((p) => p.finished && p.next === undefined && (p.type === 'series' || p.type === 'anime' || p.type === 'manga'))
  if (missing.length) {
    await Promise.all(missing.map(async (p) => { p.next = await nextAfter(p).catch(() => null) }))
    saveProgress()
  }
  // Resume, Continue watching and "next episode from the same pack" carry on with the saved source. One Kotatsu
  // picked badly (another language, a cinema copy, below 720p) is left out, so they pick the best source again.
  // Sources you chose yourself from the list stay.
  const keep = (p) => (p.stream && !p.stream.picked && media.badSource(p.stream) ? { ...p, stream: null } : p)
  send(res, 200, Object.values(progress).map(keep).sort((a, b) => b.updated - a.updated))
  recheckNext().catch(() => {})
})

// The next episode of finished shows is looked up again behind the page, one show at a time: when it comes out, and
// otherwise every 6 hours. So a show waiting for an episode comes back, with the episode's real name. "updated" stays
// as it was: the order and the other device's copy don't change.
const NEXT_EVERY = 6 * 3600 * 1000
const nextCheck = new Map() // show -> when it's next looked up (only in memory)
let checkingNext = false
async function recheckNext() {
  if (checkingNext) return
  checkingNext = true
  try {
    const due = Object.values(progress).filter((p) => p.type === 'series' && p.finished && p.next !== undefined && !(nextCheck.get(p.id) > Date.now()))
    for (const p of due.sort((a, b) => b.updated - a.updated)) {
      nextCheck.set(p.id, Date.now() + NEXT_EVERY)
      let next
      try { next = await nextAfter(p, true) } catch { nextCheck.set(p.id, Date.now() + 10 * 60 * 1000); continue } // no internet
      if (progress[p.id] !== p || JSON.stringify(next) === JSON.stringify(p.next)) continue
      p.next = next
      saveProgress()
      note(`continue watching: ${p.name}, ${next ? `next is S${next.season} E${next.episode}` : 'next episode not out yet'}`)
    }
  } finally { checkingNext = false }
}

// History: every episode, film and chapter you've watched or read lately, newest first (server/history.js).
route('GET', '/api/history', async (req, res) => send(res, 200, history.list()))
route('POST', '/api/history/remove', async (req, res) => {
  const b = await readBody(req)
  history.remove({ key: typeof b.key === 'string' ? b.key : null, id: typeof b.id === 'string' ? b.id : null })
  send(res, 200, { ok: true })
})
route('POST', '/api/history/clear', async (req, res) => { history.clear(); send(res, 200, { ok: true }) })

// Takes something out of Continue watching. Your AniList list isn't touched.
route('POST', '/api/progress/remove', async (req, res) => {
  const b = await readBody(req)
  delete progress[b.id]
  forgetProgress(b.id)
  saveProgress()
  cloud.syncSoon()
  send(res, 200, { ok: true })
})

// The episode after a finished one, so Continue watching can offer it (like Stremio). Null at the end of what's out.
async function nextAfter(b, fresh = false) {
  if (b.type === 'series') {
    const m = await media.meta('series', String(b.id), { fresh })
    const at = m.episodes.findIndex((e) => e.id === b.videoId)
    if (at < 0) return b.next || null
    const n = m.episodes[at + 1]
    const out = Date.parse(n?.released || '')
    if (out > Date.now()) { nextCheck.set(b.id, Math.min(out, Date.now() + NEXT_EVERY)); return null }
    return n ? { videoId: n.id, season: n.season, episode: n.episode, episodeName: n.name || '' } : null
  }
  if (b.type === 'anime' && b.anilistId) {
    const m = await anilist.media(b.anilistId)
    const ep = Math.floor(Number(b.episode)) + 1
    const out = m.aired ?? m.episodes
    return out && ep <= out ? { videoId: `al${b.anilistId}:${ep}`, season: null, episode: ep, episodeName: '' } : null
  }
  // Light novels: the next chapter of the volume, or the start of the next volume on your PC.
  if (b.type === 'manga-novel' && b.anilistId) {
    const [, volume, index] = /:([\d.]+):(\d+)$/.exec(b.videoId || '') || []
    const n = volume != null && novels.nextChapter(String(b.anilistId), Number(volume), Number(index))
    return n ? { videoId: `mgn${b.anilistId}:${n.volume}:${n.index}`, season: null, episode: n.volume, episodeName: n.title } : null
  }
  // Web novels: the next chapter on the site, once it's out.
  if (b.type === 'manga-webnovel') {
    const slug = String(b.id).slice(3)
    const book = await webnovels.book(slug)
    const n = Math.floor(Number(b.episode)) + 1
    return n <= book.count ? { videoId: `wn-${slug}:${n}`, season: null, episode: n, episodeName: `Chapter ${n}` } : null
  }
  // Manga: the next chapter the source (or your split volumes) has.
  if (b.type === 'manga' && b.anilistId) {
    const id = String(b.anilistId)
    const ja = String(b.id).startsWith('mgjc')
    let numbers
    if (ja && (usesVolumes(id) || !manga.savedMatch(manga.keyFor(id, true)))) numbers = Object.keys(rawsplit.chaptersOf(id)).map(Number)
    if (!numbers?.length) {
      const m = await anilist.mangaMedia(id)
      numbers = (await manga.chapters(await manga.match(m, undefined, ja))).map((c) => c.number)
    }
    const n = numbers.filter((x) => x > Number(b.episode)).sort((x, y) => x - y)[0]
    return n != null ? { videoId: `${ja ? 'mgjc' : 'mg'}${id}:${n}`, season: null, episode: n, episodeName: '' } : null
  }
  return null
}

// Every file of one episode or film on your PC: Kotatsu's finished downloads of it, plus the copy in your own folders.
function episodeFiles(watched, extra = []) {
  const copies = torrents.list().filter((j) => j.mode === 'download' && j.done && j.meta?.videoId === watched.videoId)
  const files = new Set([...copies.map((j) => j.filePath), ...extra].filter(Boolean))
  const isAnime = watched.type === 'anime'
  const own = episodeFileOnPC(isAnime ? null : watched.videoId, isAnime ? watched.anilistId : null, watched.episode)
  if (own) files.add(own)
  return { copies, files }
}
async function binEpisode(watched, copies, files) {
  const isAnime = watched.type === 'anime'
  const hasEpisode = watched.episode !== null && watched.episode !== undefined
  const episodeId = isAnime && hasEpisode ? `al${watched.anilistId}:${watched.episode}` : /^tt\d+:\d+:\d+$/.test(watched.videoId || '') ? watched.videoId : null
  for (const j of copies) await torrents.remove(j.key, false).catch(() => {})
  // Its fingerprint is kept first, so the episodes either side of it can still be listened for.
  const file = [...files].find((f) => fs.existsSync(f))
  if (episodeId && file) await introdetect.remember(episodeId, file).catch(() => {})
  for (const f of files) await recycle(f)
}

// Every episode and film you finish is remembered (finished.json: videoId -> when), so one that was missed when the
// player closed (closed from the phone, Kotatsu quit, ...) still goes to the Recycle Bin: looked for 1 minute after
// Kotatsu opens and every 30 minutes. Only files that were already on your PC when you finished them; one you
// download again later (to rewatch) stays until you finish it again.
const finishedEpisodes = loadFile('finished.json', {})
function rememberFinished(p) {
  if (!p?.videoId || !['series', 'movie', 'anime'].includes(p.type)) return
  finishedEpisodes[p.videoId] = { at: p.updated || Date.now(), id: p.id, type: p.type, name: p.name, videoId: p.videoId, anilistId: p.anilistId ?? null, episode: p.episode ?? null }
  saveFile('finished.json', finishedEpisodes)
}
for (const p of Object.values(progress)) if (p.finished && !finishedEpisodes[p.videoId]) rememberFinished(p)
// Trakt gets every movie and episode finished here, and those finished on the phone (they arrive with your progress).
trakt.useFinished(() => [...Object.values(finishedEpisodes),
  ...Object.values(progress).filter((p) => p.finished && p.videoId).map((p) => ({ at: p.updated, type: p.type, videoId: p.videoId }))])
const addedAt = (file, copies) => {
  const job = copies.find((j) => j.filePath === file)
  if (job?.added) return job.added
  try { const s = fs.statSync(file); return Math.min(s.birthtimeMs || Infinity, s.mtimeMs) } catch { return Infinity }
}
async function sweepFinished() {
  if (settings.afterFinish !== 'delete') return
  // Finished on the phone (progress that came in through syncing) counts too.
  for (const p of Object.values(progress)) if (p.finished && (finishedEpisodes[p.videoId]?.at || 0) < (p.updated || 0)) rememberFinished(p)
  for (const w of Object.values(finishedEpisodes)) {
    if (Date.now() - w.at < 10 * 60 * 1000) continue // just finished: the player's own close does it
    const { copies, files } = episodeFiles(w)
    const old = [...files].filter((f) => fs.existsSync(f) && addedAt(f, copies) < w.at)
    if (!old.length) continue
    await binEpisode(w, copies.filter((j) => old.includes(j.filePath)), new Set(old)).catch(() => {})
    note(`moved ${w.name} ${w.episode ?? ''} to the Recycle Bin (finished ${new Date(w.at).toISOString().slice(0, 10)}, left behind)`)
  }
}
setTimeout(() => { sweepFinished().catch(() => {}); setInterval(() => sweepFinished().catch(() => {}), 30 * 60 * 1000) }, 60 * 1000)

// To the Recycle Bin (so a mistake can be undone), or deleted outright if Windows won't take it there.
// Test copies (see main.js) only ever delete their own test files, outright, and never touch your Recycle Bin.
const TESTING = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
const isTestFile = (file) => path.resolve(file).toLowerCase().startsWith(path.resolve(app.getPath('userData')).toLowerCase() + path.sep)
async function recycle(file, { binOnly = false } = {}) {
  if (!file || !fs.existsSync(file)) return
  if (TESTING) {
    if (!isTestFile(file)) return note(`test copy: would have moved ${file} to the Recycle Bin`)
    return fs.promises.rm(file, { recursive: true, force: true }).catch(() => {})
  }
  try {
    await shell.trashItem(file)
  } catch {
    if (binOnly) return
    try { fs.rmSync(file, { recursive: true, force: true }) } catch { /* in use: leave it */ }
  }
}

// The bin on an "On your PC" poster: every finished file of that title goes to the Recycle Bin, whether Kotatsu
// downloaded it or it was already in your folders. Downloads still going are left alone.
route('POST', '/api/on-pc/delete', async (req, res) => {
  const { type, id } = await readBody(req)
  const isAnime = type === 'anime'
  if (isAnime ? !/^\d+$/.test(id || '') : !/^tt\d+$/.test(id || '')) return send(res, 400, { error: 'Missing title' })
  const copies = torrents.list().filter((j) => j.mode === 'download' && j.done && j.filePath
    && (isAnime ? j.kind === 'anime' && String(j.meta?.anilistId) === id : (j.kind === 'movie' || j.kind === 'series') && j.meta?.id === id))
  const files = new Set([...copies.map((j) => j.filePath), ...(isAnime ? anime.filesOf(id) : local.filesOf(id))])
  if (torrents.list().some((j) => files.has(j.filePath) && torrents.get(j.key)?.readers > 0)) return send(res, 409, { error: "It's playing right now. Close it first, then delete it." })
  for (const j of copies) await torrents.remove(j.key, false).catch(() => {}) // lets go of the file (it may still be sharing)
  for (const f of files) await recycle(f, { binOnly: true })
  const left = [...files].filter((f) => fs.existsSync(f)).length
  note(`deleted from this PC: ${type} ${id}, ${files.size - left} of ${files.size} files`)
  if (left) return send(res, 500, { error: `${left} of ${files.size} files couldn't be deleted. Something else may be using them.` })
  send(res, 200, { deleted: files.size })
})

// A finished Japanese volume: off the shelf and into the Recycle Bin. When every volume from an all-in-one download
// has gone, the download itself goes too.
async function recycleVolume(id, volume) {
  const place = raws.forget(id, volume)
  if (!place) return false
  rawsplit.forgetVolume(id, volume)
  await recycle(place)
  for (const j of torrents.list().filter((x) => x.mode === 'download' && x.done && String(x.meta?.anilistId) === String(id))) {
    if (j.meta?.type === 'manga-raw' && Number(j.meta.volume) === Number(volume)) await torrents.remove(j.key, false).catch(() => {})
    if (j.meta?.type === 'manga-raw-bundle' && j.filePath) {
      const root = raws.bundleRoot(j.filePath)
      if (raws.nextInBundle(id) !== null || Object.values(raws.downloaded(id)).some((p) => p.startsWith(root + path.sep))) continue // volumes from it are left
      await recycle(j.filePath)
      if (root !== j.filePath) await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {}) // Kotatsu's unpacked copy
      await torrents.remove(j.key, false).catch(() => {})
    }
  }
  note(`moved volume ${volume} of manga ${id} to the Recycle Bin after reading`)
  return true
}

route('POST', '/api/progress', async (req, res) => {
  const b = await readBody(req)
  if (!/^(tt\d+|al\d+|mg(j|jc|n)?\d+|wn-[a-z0-9-]{1,100})$/.test(b.id || '')) return send(res, 400, { error: 'Missing title' })
  const isAnime = b.type === 'anime'
  const before = progress[b.id]
  const finished = watchedEnough(b)
  if (planning.done(b.id)) cloud.syncSoon()
  progress[b.id] = {
    id: b.id, type: b.type, name: b.name, english: typeof b.english === 'string' ? b.english : before?.english || null, poster: b.poster, background: b.background, logo: b.logo,
    anilistId: b.anilistId ?? null, episodes: b.episodes ?? null,
    videoId: b.videoId, season: b.season ?? null, episode: b.episode ?? null, episodeName: b.episodeName || '',
    position: Number(b.position) || 0, duration: Number(b.duration) || 0, finished,
    stream: b.stream || null, updated: Date.now(),
    synced: before?.videoId === b.videoId ? before.synced : false,
    started: before?.videoId === b.videoId ? before.started : false,
    next: null,
  }
  if (finished) progress[b.id].next = before?.videoId === b.videoId && before.next ? before.next : await nextAfter(b).catch(() => null)
  saveProgress()
  history.note(progress[b.id])
  if (finished && !(before?.finished && before.videoId === b.videoId)) { rememberFinished(progress[b.id]); trakt.syncSoon() }
  pcsync.progressChanged(finished) // the phone app tells your PC by itself
  cloud.progressChanged(finished) // and the cloud mailbox, for when the other device is off
  if (String(b.type).startsWith('manga')) {
    discord.reading({ name: b.name, chapter: b.episode, page: b.position, pages: b.duration, poster: b.poster, japanese: b.type === 'manga-raw' || b.id.startsWith('mgj') })
  }
  let deleted = null
  // Only once you're on the last page (a chapter counts as read a page or two earlier, and those pages must still load).
  const onLastPage = Number(b.duration) > 0 && Number(b.position) >= Number(b.duration)
  if (finished && onLastPage && settings.afterFinish === 'delete' && b.anilistId) {
    const id = String(b.anilistId)
    if (b.type === 'manga') {
      // A downloaded chapter goes. A Japanese chapter cut from a volume: the volume goes after its last chapter.
      const gone = []
      if (manga.deleteChapter(manga.keyFor(id, String(b.id).startsWith('mgjc')), Number(b.episode))) gone.push(`chapter ${b.episode}`)
      const split = String(b.id).startsWith('mgjc') && rawsplit.chaptersOf(id)
      const here = split && split[b.episode]
      if (here && Math.max(...Object.entries(split).filter(([, c]) => c.volume === here.volume).map(([n]) => Number(n))) === Number(b.episode)) {
        if (await recycleVolume(id, here.volume)) gone.push(`volume ${here.volume}`)
      }
      deleted = gone.join(' and ') || null
    } else if (b.type === 'manga-raw') {
      if (await recycleVolume(id, Number(b.episode))) deleted = `volume ${b.episode}`
    }
  }
  let synced = null
  // Your AniList list follows what you watch and read, with nothing to set by hand:
  //  - starting an episode or chapter (a minute in, or past its first page) puts it on Watching / Reading, or on
  //    Rewatching / Rereading when you'd completed it;
  //  - each one you finish moves the progress on, and the last one sets it to Completed (a rewatch counts one more).
  const isManga = b.type === 'manga'
  const p = progress[b.id]
  const startedNow = !finished && !p.started && (isManga ? Number(b.position) >= 2 : Number(b.position) >= 60)
  if ((isAnime || isManga) && b.anilistId && settings.anilist?.token && ((finished && !p.synced) || startedNow)) {
    if (finished) p.synced = true
    p.started = true
    saveProgress()
    try {
      const m = isManga ? await anilist.mangaMedia(b.anilistId) : await anilist.media(b.anilistId)
      const n = Math.floor(Number(b.episode)) // chapter 12.5 counts as 12
      const total = (isManga ? m.chapters : m.episodes) || 0
      const list = m.list || {}
      const had = list.progress || 0
      const last = finished && total && n >= total
      let change = null
      if (list.status === 'COMPLETED') {
        if (!last) change = { status: 'REPEATING', progress: finished ? n : Math.max(n - 1, 0) } // watching it again
      } else if (list.status === 'REPEATING') {
        if (last) change = { status: 'COMPLETED', progress: total, repeat: (list.repeat || 0) + 1 }
        // Set to Rewatching with the count still at every episode (AniList leaves it there): the count starts again
        // from where the rewatch is.
        else if (total && had >= total) change = { status: 'REPEATING', progress: finished ? n : Math.max(n - 1, 0) }
        else if (finished && n > had) change = { status: 'REPEATING', progress: n }
      } else if (last) {
        change = { status: 'COMPLETED', progress: total }
      } else if (list.status !== 'CURRENT') {
        change = { status: 'CURRENT', progress: Math.max(finished ? n : n - 1, had, 0) } // not on the list, planned, paused or dropped
      } else if (finished && n > had) {
        change = { status: 'CURRENT', progress: n }
      }
      if (change) synced = { ...(await anilist.save(Number(b.anilistId), change)), finished }
      if (change && isManga) followGoal(0)
    } catch (error) {
      if (finished) p.synced = false
      p.started = false
      saveProgress()
      synced = { error: error.message }
    }
  }
  send(res, 200, { ok: true, synced, deleted })
})

// ----- Settings -----

// OMDb's email gives the key inside an example link (...&apikey=XXXXXXXX); take just the key from whatever was pasted.
// Also mends a key saved before this, when the whole link was kept (letters and digits only, so "apikey" then the key).
function omdbKeyOf(text) {
  const raw = String(text || '').trim()
  const fromLink = raw.match(/apikey=([A-Za-z0-9]+)/i) || raw.replace(/[^A-Za-z0-9]/g, '').match(/^http.*apikey([A-Za-z0-9]+)$/i)
  return fromLink ? fromLink[1] : raw.replace(/[^A-Za-z0-9]/g, '')
}
if (settings.omdbKey && omdbKeyOf(settings.omdbKey) !== settings.omdbKey) {
  settings.omdbKey = omdbKeyOf(settings.omdbKey)
  saveSettings()
}

// The page never gets the AniList login itself.
// main.js keeps the tray and Windows' start-up list in step with these settings.
const settingsWatchers = []
export const watchSettings = (fn) => settingsWatchers.push(fn)

const safeSettings = () => ({ letterboxd: seen.status(), cloud: cloud.status(), phoneApp: pcsync.enabled, background: Boolean(settings.background), startWithWindows: Boolean(settings.startWithWindows), switchMainScreen: settings.switchMainScreen !== false, folders: settings.folders, keepSeeding: settings.keepSeeding, englishTitles: Boolean(settings.englishTitles), japaneseWords: words.on(), wordsSide: settings.wordsOpen?.side !== false, omdbKey: Boolean(settings.omdbKey), tmdbKey: Boolean(settings.tmdbKey), claudeKey: Boolean(settings.claudeKey), quality: settings.quality || '1080', jimakuKey: Boolean(settings.jimakuKey), subdlKey: Boolean(settings.subdlKey), trakt: trakt.status(), afterFinish: settings.afterFinish || 'keep',
  discord: { on: Boolean(settings.discord?.on), appId: settings.discord?.appId || '' } })
route('GET', '/api/settings', async (req, res) => send(res, 200, safeSettings()))
// Updates (installed copies): where it stands; look now, get the one that's out, put it in now, or automatic on/off.
route('GET', '/api/update', async (req, res) => send(res, 200, updates.status()))

// The log (main.js keeps it): the newest part, for Settings › Problems › Copy the log, to send to whoever can fix it.
route('GET', '/api/log', async (req, res) => {
  let text = ''
  try { text = fs.readFileSync(process.kotatsuLogFile, 'utf8').slice(-60000) } catch { /* nothing logged yet */ }
  send(res, 200, { text, file: process.kotatsuLogFile || null, version: app.getVersion() })
})
// A problem the page wants recorded (an error it caught and showed you).
route('POST', '/api/log', async (req, res) => {
  const b = await readBody(req)
  if (b?.message) process.kotatsuLog?.('Page:', String(b.message).slice(0, 2000))
  send(res, 200, { ok: true })
})
route('POST', '/api/update', async (req, res) => {
  const b = await readBody(req)
  if (typeof b.automatic === 'boolean') updates.setAutomatic(b.automatic)
  if (b.check) updates.check()
  if (b.download) updates.download()
  if (b.install) updates.installNow()
  send(res, 200, updates.status())
})
// Trakt: sign in again (a new code), sign out, or send what's waiting now.
route('POST', '/api/trakt/login', async (req, res) => send(res, 200, await trakt.startLogin()))
route('POST', '/api/trakt/signout', async (req, res) => { trakt.signOut(); send(res, 200, trakt.status()) })
route('POST', '/api/trakt/sync', async (req, res) => { await trakt.sync(); send(res, 200, trakt.status()) })
route('GET', '/api/trakt', async (req, res) => send(res, 200, trakt.status()))

route('POST', '/api/settings', async (req, res) => {
  const b = await readBody(req)
  const before = structuredClone(settings)
  for (const kind of ['anime', 'movies', 'manga']) {
    if (typeof b.folders?.[kind] === 'string' && b.folders[kind].trim()) settings.folders[kind] = b.folders[kind].trim()
  }
  if (typeof b.keepSeeding === 'boolean') settings.keepSeeding = b.keepSeeding
  if (typeof b.englishTitles === 'boolean') settings.englishTitles = b.englishTitles
  if (['1080', '4k', '720', 'small'].includes(b.quality)) settings.quality = b.quality
  if (b.discord && typeof b.discord === 'object') {
    settings.discord = { ...settings.discord }
    if (typeof b.discord.on === 'boolean') settings.discord.on = b.discord.on
    if (typeof b.discord.appId === 'string') settings.discord.appId = b.discord.appId.replace(/\D/g, '').slice(0, 25)
    if (!settings.discord.on) discord.turnedOff()
  }
  if (typeof b.omdbKey === 'string') settings.omdbKey = omdbKeyOf(b.omdbKey)
  if (typeof b.tmdbKey === 'string') {
    const before = settings.tmdbKey
    settings.tmdbKey = b.tmdbKey.trim()
    try { await recs.checkKey() } catch (error) { settings.tmdbKey = before; throw error }
    saveSettings()
    recs.refresh({ force: true }).catch(() => {})
  }
  if (b.traktApp && typeof b.traktApp === 'object') {
    trakt.setApp(b.traktApp.clientId, b.traktApp.clientSecret)
    return send(res, 200, { ...safeSettings(), login: await trakt.startLogin() })
  }
  if (typeof b.letterboxd === 'string') {
    settings.letterboxd = b.letterboxd.trim().replace(/^.*letterboxd\.com\//i, '').replace(/\/.*$/, '')
    saveSettings()
    await seen.refresh({ force: true })
  }
  if (typeof b.subdlKey === 'string') settings.subdlKey = b.subdlKey.trim()
  if (typeof b.jimakuKey === 'string') {
    settings.jimakuKey = b.jimakuKey.trim()
    miner.shareJimaku(settings.jimakuKey).then((ok) => { if (ok) { settings.jimakuShared = settings.jimakuKey; saveSettings() } })
  }
  if (['keep', 'delete'].includes(b.afterFinish)) settings.afterFinish = b.afterFinish
  // The phone app says which kinds of video the phone can decode, so Play picks one it can play.
  if (b.deviceCodecs && typeof b.deviceCodecs === 'object') settings.deviceCodecs = { hevc: Boolean(b.deviceCodecs.hevc), hevc10: Boolean(b.deviceCodecs.hevc10), av1: Boolean(b.deviceCodecs.av1), avc10: Boolean(b.deviceCodecs.avc10) }
  if (!req.fromPhone && typeof b.background === 'boolean') {
    settings.background = b.background
    if (!b.background) settings.startWithWindows = false // starting hidden needs the tray to open it from
  }
  if (!req.fromPhone && typeof b.japaneseWords === 'boolean') {
    settings.japaneseWords = b.japaneseWords
  }
  if (!req.fromPhone && b.wordsOpen && typeof b.wordsOpen === 'object') {
    settings.wordsOpen = { ...settings.wordsOpen }
    for (const where of ['page', 'player', 'side']) if (typeof b.wordsOpen[where] === 'boolean') settings.wordsOpen[where] = b.wordsOpen[where]
  }
  if (!req.fromPhone && typeof b.switchMainScreen === 'boolean') settings.switchMainScreen = b.switchMainScreen
  if (!req.fromPhone && typeof b.startWithWindows === 'boolean') {
    settings.startWithWindows = b.startWithWindows
    if (b.startWithWindows) settings.background = true
  }
  try {
    saveSettings()
  } catch (error) {
    // Not saved (the file is read-only, say): what was asked for goes back to how it was, as the page then shows.
    for (const key of [...Object.keys(b), 'background', 'startWithWindows']) if (key in before) settings[key] = before[key]; else delete settings[key]
    throw error
  }
  if (settings.japaneseWords !== before.japaneseWords) note(`words: switched ${settings.japaneseWords ? 'on' : 'off'}`)
  for (const fn of settingsWatchers) try { fn() } catch { /* the tray can wait */ }
  send(res, 200, safeSettings())
})

route('GET', '/api/discord', async (req, res) => send(res, 200, await discord.test()))

// Kotatsu on your phone (Settings): turn it on or off, the code to scan, and unlinking every phone.
route('GET', '/api/phone', async (req, res) => send(res, 200, await phone.info()))
// ----- The phone app's link with your PC (phone side) -----
route('GET', '/api/pc', async (req, res) => send(res, 200, pcsync.status()))
route('POST', '/api/pc/link', async (req, res) => send(res, 200, await pcsync.linkWith(await readBody(req))))
route('POST', '/api/pc/unlink', async (req, res) => send(res, 200, pcsync.unlink()))
route('POST', '/api/pc/sync', async (req, res) => { const [, lan] = await Promise.all([cloud.syncNow().catch(() => {}), pcsync.syncNow()]); send(res, 200, lan) })
route('POST', '/api/pc/sync-soon', async (req, res) => { pcsync.syncSoon(); cloud.syncSoon(); send(res, 200, { ok: true }) })
// The cloud mailbox (Settings): how it's going, and setting it up by hand when Kaizen's Supabase isn't next to Kotatsu.
route('GET', '/api/cloud', async (req, res) => send(res, 200, cloud.status()))
route('POST', '/api/cloud', async (req, res) => { if (req.fromPhone) return send(res, 403, { error: 'Set this up on the PC.' }); send(res, 200, await cloud.setUp(await readBody(req))) })

// The phone's player couldn't play a video: what really went wrong goes in the log here and on the PC.
// On the PC they're also kept in user-data\phone-problems.txt, which is never trimmed. They travel through the cloud
// mailbox (so away from home too), or straight over Wi-Fi when there's no mailbox.
const PHONE_PROBLEMS = path.join(app.getPath('userData'), 'phone-problems.txt')
function phoneProblem(line, at = Date.now()) {
  line = line.slice(0, 1500)
  note(`phone player: ${line}`)
  const when = new Date(at).toISOString().replace('T', ' ').slice(0, 19)
  fs.appendFile(PHONE_PROBLEMS, `${when}  ${line}\n`, () => {})
}
route('POST', '/api/phone/problem', async (req, res) => {
  const b = await readBody(req)
  if (req.fromPhone) { phoneProblem(String(b.line || ''), Number(b.at) || Date.now()); return send(res, 200, { ok: true }) }
  if (!pcsync.enabled) return send(res, 403, { error: 'Only the phone app sends this.' })
  const job = torrents.list().find((j) => j.key === b.key)
  const line = `${String(b.why || '?').slice(0, 900)} | ${String(b.file || '').slice(0, 200)}`
    + (job ? ` | ${job.done ? 'downloaded' : `${Math.round(job.progress * 100)}% ${job.peers} peers${job.error ? ` error ${job.error}` : ''}`}` : ' | no job')
  note(`phone player: ${line}`)
  if (cloud.on()) cloud.queueProblem(line)
  else pcsync.ask('/api/phone/problem', { body: { line, at: Date.now() } }).catch(() => {})
  send(res, 200, { ok: true })
})

// ----- A linked phone app (PC side) -----
const PHONE_BUNDLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'android', 'app', 'src', 'main', 'assets', 'kotatsu')
const phoneOnly = (req, res) => { if (req.fromPhone) return true; send(res, 403, { error: 'Only for a linked phone.' }); return false }
function phoneUpdate() {
  let bundle = null
  let apk = null
  try { bundle = { built: Number(fs.readFileSync(path.join(PHONE_BUNDLE, 'built.txt'), 'utf8')) || 0 } } catch { /* not built yet */ }
  try { apk = { versionCode: JSON.parse(fs.readFileSync(path.join(PHONE_BUNDLE, '..', '..', '..', '..', '..', '..', 'kotatsu-apk.json'), 'utf8')).versionCode } } catch { /* not built yet */ }
  return { bundle, apk }
}
// Kotatsu's code changed since the phone's copy was built: build it again (in the background), so a linked phone
// updates itself. Needs the phone app's build tools (mobile/node_modules, from build-apk.cmd).
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let rebuilding = null
let checkedBundle = 0
function rebuildPhoneBundleIfOld() {
  if (rebuilding || Date.now() - checkedBundle < 60000 || TESTING) return
  checkedBundle = Date.now()
  const tool = path.join(ROOT, 'mobile', 'node', 'build-node.mjs')
  if (!fs.existsSync(path.join(ROOT, 'mobile', 'node_modules', 'esbuild'))) return
  let built = 0
  try { built = Number(fs.readFileSync(path.join(PHONE_BUNDLE, 'built.txt'), 'utf8')) || 0 } catch { /* never built */ }
  const newest = (dir) => fs.readdirSync(dir).reduce((m, n) => Math.max(m, fs.statSync(path.join(dir, n)).mtimeMs), 0)
  const changed = Math.max(newest(path.join(ROOT, 'server')), newest(path.join(ROOT, 'renderer')), newest(path.join(ROOT, 'mobile', 'node')))
  if (changed <= built) return
  rebuilding = new Promise((resolve) => {
    execFile(process.execPath, [tool], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: path.dirname(tool), timeout: 180000, windowsHide: true }, (error) => {
      note(error ? `phone copy didn't build: ${error.message.split('\n')[0]}` : 'phone copy rebuilt (a linked phone picks it up)')
      rebuilding = null
      resolve()
    })
  })
}
if (settings.phone?.on) setTimeout(rebuildPhoneBundleIfOld, 20000)

// The log says when the phone gets in touch (at most every 10 minutes), so a problem with the link can be found.
let phoneSeen = 0
const notePhone = (what) => { if (Date.now() - phoneSeen > 600000) { phoneSeen = Date.now(); note(`phone: ${what}`) } }
route('POST', '/api/phone/sync', async (req, res) => {
  if (!phoneOnly(req, res)) return
  notePhone('synced')
  rebuildPhoneBundleIfOld()
  const b = await readBody(req)
  if (mergeProgress(b.progress, b.gone)) saveProgress()
  for (const line of Array.isArray(b.lines) ? b.lines.slice(0, 50) : []) phoneLines.push(line)
  finishPhoneLines()
  for (const bubble of Array.isArray(b.bubbles) ? b.bubbles.slice(0, 10) : []) {
    const reply = await saveBubble(bubble).catch((error) => ({ error: error.message }))
    note(`phone bubble: ${reply.error || 'saved'}`)
  }
  send(res, 200, {
    progress, gone: progressGone(), update: phoneUpdate(), cloud: cloud.forPhone(),
    // (A test copy never hands over the AniList login: the phone would then change your real AniList.)
    settings: { anilistClientId: settings.anilistClientId || '', anilist: TESTING ? null : settings.anilist || null, jimakuKey: settings.jimakuKey || '', omdbKey: settings.omdbKey || '', quality: settings.quality || '', letterboxd: settings.letterboxd || '' },
  })
})
// The phone's copy of Kotatsu's screens and server, so it updates itself from here.
route('GET', '/phone/bundle', async (req, res) => {
  if (!phoneOnly(req, res)) return
  const files = []
  const walk = (dir, rel = '') => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      if (fs.statSync(full).isDirectory()) walk(full, `${rel}${name}/`)
      else files.push({ path: rel + name, size: fs.statSync(full).size })
    }
  }
  try { walk(PHONE_BUNDLE) } catch { /* not built */ }
  note('phone: downloading the newer Kotatsu')
  send(res, 200, files)
})
route('GET', '/phone/bundle/file', async (req, res, q) => {
  if (!phoneOnly(req, res)) return
  const file = path.resolve(PHONE_BUNDLE, q.get('path') || '')
  if (!file.startsWith(path.resolve(PHONE_BUNDLE) + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end() }
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(file).size })
  fs.createReadStream(file).pipe(res)
})

// Lines saved on the phone: the PC streams the same video, cuts the clip, and hands it to Anki Card Miner (straight
// away if it's open, else when it next opens). One at a time, in the background.
const phoneLines = []
// Lines and bubbles from the phone that came through the cloud mailbox are finished the same way.
cloud.handlers.lines = (lines) => { phoneLines.push(...lines.slice(0, 50)); finishPhoneLines() }
cloud.handlers.problems = (list) => { for (const p of list.slice(0, 50)) phoneProblem(String(p.line || ''), p.at) }
cloud.handlers.bubbles = async (bubble) => note(`phone bubble: ${(await saveBubble(bubble).catch((error) => ({ error: error.message }))).error || 'saved'}`)
let finishingLines = false
async function finishPhoneLines() {
  if (finishingLines) return
  finishingLines = true
  try {
    while (phoneLines.length) {
      const line = phoneLines.shift()
      if (!/^[0-9a-f]{40}$/.test(line?.stream?.infoHash || '')) continue
      const opened = torrents.open({ ...line.stream, title: String(line.title || ''), kind: line.kind === 'anime' ? 'anime' : line.kind === 'series' ? 'series' : 'movie', meta: line.meta || {}, mode: 'stream' })
      try {
        await readyToRead(opened)
        opened.cues = line.cues
        const payload = { savedAt: Number(line.savedAt) || Date.now(), currentTime: Number(line.currentTime) || 0, title: line.title, episode: line.episode, mediaId: line.mediaId, path: null, streamUrl: `http://127.0.0.1:${port}/raw/${opened.key}` }
        const reply = await miner.queueLine(opened, payload, inputFor(opened), await probeFor(opened).catch(() => null))
        note(`phone line: ${reply.error || reply.sentence}`)
      } catch (error) {
        note(`phone line failed: ${error.message}`)
      } finally {
        if (!torrents.list().some((j) => j.key === opened.key && j.mode === 'download')) await torrents.close(opened.key).catch(() => {})
        probes.delete(opened.key)
      }
    }
  } finally {
    finishingLines = false
  }
}

// Casting from the phone: the TV fetches the video and the subtitle lines itself, so it's given the key in the link.
route('GET', '/api/phone/cast-key', async (req, res) => (req.fromPhone ? send(res, 200, { key: settings.phone?.token || '' }) : send(res, 403, { error: 'Only for a linked phone.' })))
route('GET', /^\/cast-subs\/([\w-]+)\.vtt$/, async (req, res, q, [key]) => {
  const found = job(key)
  const from = Number(q.get('from')) || 0
  const stamp = (t) => { t = Math.max(t, 0); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${(t % 60).toFixed(3).padStart(6, '0')}` }
  const lines = (found.cues?.[q.get('lang') === 'ja' ? 'ja' : 'en'] || []).filter((c) => c.end > from)
  res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' })
  res.end('WEBVTT\n\n' + lines.map((c) => `${stamp(c.start - from)} --> ${stamp(c.end - from)}\n${c.text}\n`).join('\n'))
})
// The phone app casting: opens the way for the TV, and says what kind of file the video is.
route('POST', '/api/phone/cast-open', async (req, res) => {
  if (!pcsync.enabled) return send(res, 403, { error: 'Only in the phone app.' })
  const b = await readBody(req)
  const found = torrents.get(String(b.key || ''))
  const name = (found?.fileName || found?.filePath || '').toLowerCase()
  const mime = /\.mp4$|\.m4v$/.test(name) ? 'video/mp4' : /\.webm$/.test(name) ? 'video/webm' : 'video/x-matroska'
  send(res, 200, { ...(await phone.openForCast(handle)), mime })
})
route('POST', '/api/phone', async (req, res) => {
  if (req.fromPhone) return send(res, 403, { error: 'Change this in Kotatsu on your PC.' })
  const b = await readBody(req)
  send(res, 200, b.unlink ? await phone.unlink() : await phone.turn(Boolean(b.on)))
})

// Japanese subtitles from Jimaku: which episodes of an anime have them, and the lines for a playing episode.
route('GET', /^\/api\/anime\/(\d+)\/japanese$/, async (req, res, q, [id]) => {
  send(res, 200, await jimaku.episodesWithSubs(Number(id)).catch((error) => ({ available: false, problem: error.message })))
})
// Movies and shows from the catalogue that are really anime (for the search page): matches are the ones on AniList
// (with those anime in media); animated are Japanese animation that isn't on AniList's list, kept as they are.
route('GET', '/api/anime/same-as', async (req, res, q) => {
  const items = (q.get('items') || '').split(',').map((x) => x.split(':')).filter(([type, id]) => /^(movie|series)$/.test(type) && /^tt\d+$/.test(id)).slice(0, 60)
  const matches = await animeids.anilistFor(items.map(([, id]) => id)).catch(() => ({}))
  const wanted = [...new Set(Object.values(matches).flat())].slice(0, 50)
  const rest = items.filter(([, id]) => !matches[id])
  // Search waits on this, so a title whose details haven't come back within 0.8 s counts as not anime this time; the
  // lookup carries on and is saved, so the next search sorts it right.
  const inTime = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 800))])
  const metas = await Promise.all(rest.map(([type, id]) => inTime(media.meta(type, id).catch(() => null))))
  const animated = rest.filter((_, i) => metas[i] && metas[i].genres.some((g) => /animation/i.test(g)) && /japan/i.test(metas[i].country)).map(([, id]) => id)
  send(res, 200, { matches, animated, media: wanted.length ? await anilist.byIds(wanted.map(String)).catch(() => []) : [] })
})

// Episodes that are all filler (from animefillerlist.com), for the "Filler" mark on them.
route('GET', /^\/api\/anime\/(\d+)\/filler$/, async (req, res, q, [id]) => {
  const m = await anilist.media(id).catch(() => null)
  send(res, 200, { episodes: m ? await filler.fillerEpisodes([m.english, m.romaji, m.name]).catch(() => []) : [] })
})
route('GET', /^\/api\/jimaku\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  send(res, 200, { cues: await jimaku.cuesFor(found.meta?.anilistId, found.meta?.episode) })
})

// Clear cache (Settings): how much there is, and clearing it.
route('GET', '/api/cache', async (req, res) => send(res, 200, await cache.sizes()))
route('POST', '/api/cache/clear', async (req, res) => send(res, 200, await cache.clear()))

// Rotten Tomatoes (and Metacritic) scores, from OMDb with your free key.
route('GET', '/api/ratings', async (req, res, q) => {
  send(res, 200, await media.ratings(q.get('id'), settings.omdbKey, { name: q.get('name'), year: q.get('year'), type: q.get('type') }))
})

route('GET', '/api/miner', async (req, res) => {
  const reply = await miner.status({})
  send(res, 200, { connected: reply.connected })
})

// ----- The page -----

function serveFile(res, name) {
  const file = path.join(RENDERER, name)
  if (!file.startsWith(RENDERER) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404)
    return res.end()
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
  fs.createReadStream(file).pipe(res)
}

async function handle(req, res) {
  // Refuses anything that isn't Kotatsu's own page talking to it, so websites can't use it.
  if (!req.fromPhone && req.headers.host !== `127.0.0.1:${port}`) {
    res.writeHead(403)
    return res.end()
  }
  const url = new URL(req.url, `http://127.0.0.1:${port}`)
  for (const r of routes) {
    if (r.method !== req.method) continue
    const match = typeof r.pattern === 'string' ? (r.pattern === url.pathname ? [] : null) : r.pattern.exec(url.pathname)
    if (!match) continue
    try {
      await r.handler(req, res, url.searchParams, typeof r.pattern === 'string' ? [] : match.slice(1))
    } catch (error) {
      // Real failures go in the log (main.js), with which page asked; "not found"-type answers don't.
      if (!error.status || error.status >= 500) process.kotatsuLog?.(`Server error on ${req.method} ${url.pathname}:`, error)
      if (!res.headersSent) send(res, error.status || 500, { error: error.message })
      else res.destroy()
    }
    return
  }
  if (req.method === 'GET') return serveFile(res, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
  res.writeHead(404)
  res.end()
}

export function startServer() {
  return new Promise((resolve) => {
    server = http.createServer(handle)
    server.listen(Number(process.env.KOTATSU_PORT) || 0, '127.0.0.1', () => {
      port = server.address().port
      miner.setPort(port)
      // Test copies stay off the network.
      if (!TESTING || process.env.KOTATSU_PHONE_PORT) phone.start(handle)
      recheckNext().catch(() => {}) // before Home first asks, where it can
      setInterval(() => shareGoal().catch(() => {}), 20000).unref()
      resolve(port)
    })
  })
}

export async function stopServer() {
  // Where you got to goes up before closing (the other device picks it up), but closing never waits more than 5 s for it.
  await Promise.race([cloud.syncNow().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))])
  server?.close()
  phone.stop()
  await torrents.stopAll()
}
