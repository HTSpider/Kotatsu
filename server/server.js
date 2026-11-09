// Kotatsu's local server. The window loads its page from here and asks it for everything else.
// Only this PC can reach it, and only through 127.0.0.1.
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
import * as anilist from './anilist.js'
import * as anime from './anime.js'
import * as manga from './manga.js'
import * as raws from './raws.js'
import * as rawsplit from './rawsplit.js'
import * as local from './local.js'
import * as news from './news.js'
import * as discord from './discord.js'
import * as cache from './cache.js'
import * as jimaku from './jimaku.js'
import * as introdetect from './introdetect.js'
import * as filler from './filler.js'
import * as animeids from './animeids.js'
import { note } from './log.js'
import { settings, saveSettings, progress, saveProgress } from './store.js'

const RENDERER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'renderer')
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }

let server = null
let port = 0
const probes = new Map() // key -> Promise of the file's tracks

const routes = []
const route = (method, pattern, handler) => routes.push({ method, pattern, handler })
// A local add-on, if there is one (kept out of the public code), can add its own routes. Kotatsu works the same without it.
let extras = {}
import('./private.js').then((m) => { extras = m.addRoutes?.({ route, send, readBody }) || {} }).catch(() => {})

function send(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(data)
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    return {}
  }
}

function job(key) {
  const found = torrents.get(key)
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
      return { n: 1000 + i, codec: 'subrip', language, title: name, forced: /forced/i.test(name), file: path.join(folder, n) }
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
// candidates are warmed up when a page opens, and Play takes the one with the most people actually connected.
// For playing one episode, a release of just that episode starts much sooner than a season pack (whose pieces are
// spread over every episode, so fewer people have the ones needed). Packs only when there's no decent single.
const forPlaying = (list) => {
  const singles = list.filter((s) => !isPack(s) && s.seeders >= 10)
  return singles.length ? singles : list
}

function pickBest(list, options = {}) {
  const ranked = media.rankStreams(forPlaying(list), options).slice(0, 3)
  let choice = ranked[0] || null
  let most = 0
  for (const s of ranked) {
    const now = torrents.live(s.infoHash)
    if (now?.ready && now.peers > most) {
      most = now.peers
      choice = s
    }
  }
  return choice
}
const warmTop = (list) => media.rankStreams(forPlaying(list)).slice(0, 3).forEach((s) => torrents.warm(s.infoHash, s.trackers))

// ----- Movies and shows -----

route('GET', '/api/catalog', async (req, res, q) => {
  send(res, 200, await media.catalog(q.get('type'), { search: q.get('search'), genre: q.get('genre'), year: q.get('year'), sort: q.get('sort') }))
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
})

route('GET', '/api/meta', async (req, res, q) => {
  send(res, 200, { ...(await media.meta(q.get('type'), q.get('id'))), onPC: local.videosOf(q.get('id')) })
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
  if (!episodes.length) return send(res, 200, { queued: 0, pack: false })
  const lists = await inTurns(episodes, 8, (e) => media.streams('series', e.id).catch(() => []))
  const covers = new Map()
  for (const list of lists) for (const hash of new Set(list.map((s) => s.infoHash))) covers.set(hash, (covers.get(hash) || 0) + 1)
  const ranked = media.rankStreams(lists.flat().filter((s) => s.seeders >= 3))
  const pack = ranked.find((s) => covers.get(s.infoHash) >= Math.max(2, Math.ceil(episodes.length * 0.6)))?.infoHash || null
  let queued = 0
  episodes.forEach((e, i) => {
    const stream = (pack && lists[i].find((s) => s.infoHash === pack)) || media.bestStream(lists[i])
    if (!stream) return
    const meta = {
      id: m.id, type: 'series', name: m.name, poster: m.poster, background: m.background, logo: m.logo, country: m.country,
      videoId: e.id, season: e.season, episode: e.episode, episodeName: e.name || '',
    }
    torrents.open({ infoHash: stream.infoHash, fileIdx: stream.fileIdx, trackers: stream.trackers || [], title: m.name, kind: 'series', meta, mode: 'download' })
    queued++
  })
  send(res, 200, { queued, pack: Boolean(pack) })
})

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
  send(res, 200, metas.filter(Boolean).map((m) => ({ id: m.id, type: m.type, name: m.name, year: m.year, poster: m.poster, rating: m.rating, onPC: local.videosOf(m.id).length })))
})

route('POST', '/api/local/open', async (req, res) => {
  const b = await readBody(req)
  const filePath = local.fileFor(String(b.videoId || ''))
  if (!filePath) return send(res, 404, { error: "That file isn't in your Movies & Shows folder any more." })
  const opened = torrents.openLocal({ filePath, title: String(b.meta?.name || ''), kind: b.meta?.type === 'series' ? 'series' : 'movie', meta: b.meta || {} })
  send(res, 200, { key: opened.key })
})

route('GET', '/api/streams', async (req, res, q) => {
  const list = await media.streams(q.get('type'), q.get('id'))
  send(res, 200, { streams: list, best: pickBest(list) })
})

// ----- Play and Download -----

route('POST', '/api/open', async (req, res) => {
  const body = await readBody(req)
  if (!/^[0-9a-f]{40}$/.test(body.infoHash || '')) return send(res, 400, { error: 'Missing stream' })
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
  send(res, 200, { key: opened.key })
})

route('GET', '/api/jobs', async (req, res) => send(res, 200, [...torrents.list(), ...manga.list()]))

route('POST', /^\/api\/jobs\/([\w-]+)\/(pause|resume|remove|close)$/, async (req, res, q, [key, action]) => {
  const body = await readBody(req)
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
      const copies = torrents.list().filter((j) => j.mode === 'download' && j.done && j.meta?.videoId === watched.videoId)
      const files = new Set(copies.map((j) => j.filePath).filter(Boolean))
      if ((watchedJob.mode === 'local' || watchedJob.mode === 'download') && watchedJob.done && watchedJob.filePath) files.add(watchedJob.filePath)
      const isAnime = watched.type === 'anime'
      const own = episodeFileOnPC(isAnime ? null : watched.videoId, isAnime ? watched.anilistId : null, watched.episode)
      if (own) files.add(own)
      const hasEpisode = watched.episode !== null && watched.episode !== undefined
      const episodeId = isAnime && hasEpisode ? `al${watched.anilistId}:${watched.episode}` : /^tt\d+:\d+:\d+$/.test(watched.videoId || '') ? watched.videoId : null
      setTimeout(async () => {
        for (const j of copies) await torrents.remove(j.key, false).catch(() => {})
        // Its fingerprint is kept first, so the episodes either side of it can still be listened for.
        const file = [...files].find((f) => fs.existsSync(f))
        if (episodeId && file) await introdetect.remember(episodeId, file).catch(() => {})
        for (const f of files) await recycle(f)
      }, 2500)
      if (files.size) {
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
    else await torrents.close(key)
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
  const stream = await torrents.readStream(found, start, end)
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
route('POST', '/api/save-bubble', async (req, res) => {
  const b = await readBody(req)
  const picture = String(b.picture || '')
  if (!picture.startsWith('data:image/png;base64,')) return send(res, 400, { error: 'No picture of the bubble.' })
  const file = path.join(app.getPath('temp'), `kotatsu-bubble-${Date.now()}.png`)
  fs.writeFileSync(file, Buffer.from(picture.split(',')[1], 'base64'))
  const text = await readJapanese(file)
  fs.rm(file, { force: true }, () => {})
  if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) return send(res, 200, { error: 'No Japanese was found in that box. Try drawing it around just the speech bubble.' })
  const reply = await miner.manga({ text, picture, title: String(b.title || ''), chapter: b.chapter ?? null, page: b.page ?? null, mediaId: b.mediaId ?? null, poster: String(b.poster || '') })
  send(res, 200, reply.error ? { error: reply.error, text } : { sentence: reply.sentence || text.replace(/\n/g, '') })
})

// The lines the player is showing, kept so Anki Card Miner can save lines while streaming.
route('POST', /^\/api\/player-subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const b = await readBody(req)
  const clean = (list) => (Array.isArray(list) ? list : []).filter((c) => c && typeof c.text === 'string').map((c) => ({ start: Number(c.start), end: Number(c.end), text: c.text }))
  found.cues = { ja: clean(b.ja), en: clean(b.en) }
  send(res, 200, { ok: true })
})
route('GET', /^\/api\/miner-subs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  send(res, 200, { japanese: found.cues?.ja || [], english: found.cues?.en || [] })
})

// Japanese subtitles for a movie or show episode from OpenSubtitles (through Stremio's free service), for videos
// with none inside. The one whose release name is most like the video's file is picked, so the timing is likeliest to match.
const openSubs = new Map()
route('GET', /^\/api\/opensubs\/([\w-]+)$/, async (req, res, q, [key]) => {
  const found = job(key)
  const meta = found.meta || {}
  const id = String(meta.videoId || meta.id || '')
  const type = meta.type === 'series' ? 'series' : 'movie'
  if (!/^tt\d+(:\d+:\d+)?$/.test(id)) return send(res, 200, { cues: [] })
  if (!openSubs.has(key)) {
    openSubs.set(key, (async () => {
      const list = await fetch(`https://opensubtitles-v3.strem.io/subtitles/${type}/${id}.json`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json())
      const words = (t) => new Set(String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1))
      const mine = words(found.fileName || found.title)
      const score = (s) => [...words(`${s.movieReleaseName} ${s.subtitleFileName}`)].filter((w) => mine.has(w)).length
      const japanese = (list.subtitles || []).filter((s) => s.lang === 'jpn').sort((a, b) => score(b) - score(a))
      for (const s of japanese.slice(0, 3)) {
        const text = await fetch(s.url, { signal: AbortSignal.timeout(15000) }).then((r) => r.text()).catch(() => '')
        const cues = player.parseSrt(text.replace(/^\uFEFF/, ''))
        if (cues.length > 20) return cues
      }
      return []
    })().catch(() => { openSubs.delete(key); return [] }))
  }
  send(res, 200, { cues: await openSubs.get(key) })
})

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
  send(res, 200, await miner.saveLine(miner.playing(found, Number(body.currentTime) || 0, Boolean(body.paused))))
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
    anilist.browse({ sort: 'POPULARITY_DESC', ...anilist.thisSeason() }).catch(() => []),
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

route('GET', '/api/anime/streams', async (req, res, q) => {
  const zip = await anime.aniZip(Number(q.get('id')))
  if (!zip.kitsu) return send(res, 200, { streams: [], best: null })
  const list = await media.streams('series', `kitsu:${zip.kitsu}:${Number(q.get('episode'))}`)
  const english = q.get('audio') === 'en'
  send(res, 200, { streams: english ? media.rankStreams(list, { english }) : list, best: pickBest(list, { english }) })
})

// Season packs: torrents holding many episodes. Torrentio names the pack and the file inside separately, so a pack is
// a source whose torrent name isn't just the episode's file name.
const plainName = (s) => s.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').replace(/[^a-z0-9]/g, '')
const isPack = (s) => s.filename && plainName(s.release) !== plainName(s.filename)

route('GET', '/api/anime/packs', async (req, res, q) => {
  const id = Number(q.get('id'))
  const zip = await anime.aniZip(id)
  if (!zip.kitsu) return send(res, 200, { packs: [], best: null })
  const all = await media.streams('series', `kitsu:${zip.kitsu}:1`)
  const english = q.get('audio') === 'en'
  const packs = all.filter(isPack)
  send(res, 200, { packs: english ? media.rankStreams(packs, { english }) : packs, best: media.bestStream(packs, { english }) })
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
  const lists = await inTurns(wanted, 8, (e) => media.streams('series', `kitsu:${zip.kitsu}:${e.episode}`).catch(() => []))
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
      const at = files.findIndex((f) => /\.(mkv|mp4|avi|webm|m4v)$/i.test(f.name) &&
        new RegExp(`(?:E|EP|Episode ?|\\s-\\s|[\\s_.\\[(])0*${n}(?:v\\d)?(?=[\\s_.\\])\\-]|$)`, 'i').test(f.name.replace(/\b(?:1080|720|480|2160)p?\b|x26[45]|10.?bits?/gi, ' ')))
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
route('POST', '/api/anime/open-local', async (req, res) => {
  const b = await readBody(req)
  const filePath = anime.fileFor(Number(b.meta?.anilistId), Number(b.meta?.episode))
  if (!filePath) return send(res, 404, { error: "That episode isn't on your PC any more." })
  const opened = torrents.openLocal({ filePath, title: String(b.meta.name || ''), kind: 'anime', meta: b.meta })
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

route('GET', '/api/manga/home', async (req, res) => {
  const [list, trending, popular] = await Promise.all([
    anilist.myMangaList().catch(() => null),
    anilist.browseManga({ sort: 'TRENDING_DESC' }).catch(() => []),
    anilist.browseManga({ sort: 'POPULARITY_DESC' }).catch(() => []),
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
  const onPC = Object.keys(raws.downloaded(id)).length
  if (onPC && !rawsplit.busy(id) && rawsplit.needsSplit(id)) rawsplit.splitAll(id).catch(() => {})
  const chapterList = Object.keys(split).map(Number).sort((a, b) => a - b).map((n) => ({ id: `vol-${n}`, number: n, title: `Chapter ${n}`, volume: split[n].volume }))
  return { chapterList, downloaded: chapterList.map((c) => c.number), volumesOnPC: onPC, splitting: rawsplit.busy(id) || raws.splitting.has(String(id)) }
}
// Progress of splitting (and of unpacking an all-in-one download first), for the card on the manga page.
route('GET', /^\/api\/raws\/(\d+)\/split$/, async (req, res, q, [id]) => {
  send(res, 200, { ...rawsplit.status(id), unpacking: raws.splitting.has(id) })
})

const usesVolumes = (id) => manga.savedMatch(manga.keyFor(id, true))?.source === 'volumes'

route('GET', /^\/api\/manga\/(\d+)$/, async (req, res, q, [id]) => {
  const ja = q.get('lang') === 'ja'
  const m = await anilist.mangaMedia(id)
  if (ja && q.get('source') === 'volumes') manga.setMatch(manga.keyFor(id, true), 'volumes', 'volumes', 'Your volumes')
  else if (ja && q.get('source') && usesVolumes(id)) manga.forgetMatch(manga.keyFor(id, true))
  const found = ja && usesVolumes(id) ? null : await manga.match(m, q.get('source') || undefined, ja).catch(() => null)
  if (ja && (!found || usesVolumes(id))) {
    return send(res, 200, {
      ...m, lang: 'ja', volumesMode: true, ...volumesView(id),
      source: { source: 'volumes', title: (() => { const n = Object.keys(raws.downloaded(id)).length; return `${n} volume${n === 1 ? '' : 's'} on your PC` })() },
      sources: [...manga.JAPANESE.map((key) => ({ key, name: manga.SOURCES[key].name })), { key: 'volumes', name: 'Volumes (Nyaa)' }],
      chaptersProblem: null, noChapterSite: !found,
    })
  }
  const chapters = await manga.chapters(found).catch((error) => ({ error: error.message }))
  send(res, 200, {
    ...m, lang: ja ? 'ja' : 'en',
    source: found, sources: [...(ja ? manga.JAPANESE : manga.ENGLISH).map((key) => ({ key, name: manga.SOURCES[key].name })), ...(ja ? [{ key: 'volumes', name: 'Volumes (Nyaa)' }] : [])],
    // Sources sometimes list a chapter twice (an extra or a re-upload); one of each number is kept.
    chapterList: Array.isArray(chapters) ? [...new Map(chapters.map((c) => [c.number, c]).reverse()).values()].sort((a, b) => a.number - b.number) : [],
    chaptersProblem: chapters.error || null,
    downloaded: Object.keys(manga.downloaded(manga.keyFor(id, ja))).map(Number),
  })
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
  const number = Number(q.get('chapter'))
  const ja = q.get('lang') === 'ja'
  if (ja) {
    const fromVolume = await rawsplit.chapterPages(id, number)
    if (fromVolume && (usesVolumes(id) || !manga.localPages(manga.keyFor(id, true), number))) {
      return send(res, 200, { pages: fromVolume.map((f) => `/api/raws/file?p=${encodeURIComponent(f)}`), local: true })
    }
  }
  const local = manga.localPages(manga.keyFor(id, ja), number)
  if (local) return send(res, 200, { pages: local.map((p) => `/api/manga/file?p=${encodeURIComponent(p)}`), local: true })
  const m = await anilist.mangaMedia(id)
  const found = await manga.match(m, undefined, ja)
  const chapter = (await manga.chapters(found)).find((c) => c.number === number)
  if (!chapter) return send(res, 404, { error: "That chapter isn't on this source." })
  const urls = await manga.pages(found.source, chapter.id)
  send(res, 200, { pages: urls.map((u) => `/api/manga/image?s=${found.source}&u=${encodeURIComponent(u)}`), local: false })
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
    warmTop(list)
  } catch { /* only a head start */ }
})

// ----- Where you're up to -----

route('GET', '/api/progress', async (req, res) => {
  // Finished episodes saved before Kotatsu noted what comes next get it worked out once now.
  const missing = Object.values(progress).filter((p) => p.finished && p.next === undefined && (p.type === 'series' || p.type === 'anime' || p.type === 'manga'))
  if (missing.length) {
    await Promise.all(missing.map(async (p) => { p.next = await nextAfter(p).catch(() => null) }))
    saveProgress()
  }
  send(res, 200, Object.values(progress).sort((a, b) => b.updated - a.updated))
})

// Takes something out of Continue watching. Your AniList list isn't touched.
route('POST', '/api/progress/remove', async (req, res) => {
  const b = await readBody(req)
  delete progress[b.id]
  saveProgress()
  send(res, 200, { ok: true })
})

// The episode after a finished one, so Continue watching can offer it (like Stremio). Null at the end of what's out.
async function nextAfter(b) {
  if (b.type === 'series') {
    const m = await media.meta('series', String(b.id))
    const at = m.episodes.findIndex((e) => e.id === b.videoId)
    const n = at >= 0 ? m.episodes[at + 1] : null
    return n ? { videoId: n.id, season: n.season, episode: n.episode, episodeName: n.name || '' } : null
  }
  if (b.type === 'anime' && b.anilistId) {
    const m = await anilist.media(b.anilistId)
    const ep = Math.floor(Number(b.episode)) + 1
    const out = m.aired ?? m.episodes
    return out && ep <= out ? { videoId: `al${b.anilistId}:${ep}`, season: null, episode: ep, episodeName: '' } : null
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

// To the Recycle Bin (so a mistake can be undone), or deleted outright if Windows won't take it there.
// Test copies (see main.js) only ever delete their own test files, outright, and never touch your Recycle Bin.
const TESTING = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
const isTestFile = (file) => path.resolve(file).toLowerCase().startsWith(path.resolve(app.getPath('userData')).toLowerCase() + path.sep)
async function recycle(file) {
  if (!file || !fs.existsSync(file)) return
  if (TESTING) {
    if (!isTestFile(file)) return note(`test copy: would have moved ${file} to the Recycle Bin`)
    return fs.promises.rm(file, { recursive: true, force: true }).catch(() => {})
  }
  try {
    await shell.trashItem(file)
  } catch {
    try { fs.rmSync(file, { recursive: true, force: true }) } catch { /* in use: leave it */ }
  }
}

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
      if (Object.values(raws.downloaded(id)).some((p) => p.startsWith(root + path.sep))) continue // volumes from it are left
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
  if (!/^(tt\d+|al\d+|mg(j|jc)?\d+)$/.test(b.id || '')) return send(res, 400, { error: 'Missing title' })
  const isAnime = b.type === 'anime'
  const before = progress[b.id]
  // Anime counts as watched a little earlier, since the end credits and preview are long.
  const finished = Number(b.duration) > 0 && Number(b.position) / Number(b.duration) > (isAnime ? 0.85 : 0.92)
  progress[b.id] = {
    id: b.id, type: b.type, name: b.name, poster: b.poster, background: b.background, logo: b.logo,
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
        else if (finished && n > had) change = { status: 'REPEATING', progress: n }
      } else if (last) {
        change = { status: 'COMPLETED', progress: total }
      } else if (list.status !== 'CURRENT') {
        change = { status: 'CURRENT', progress: Math.max(finished ? n : n - 1, had, 0) } // not on the list, planned, paused or dropped
      } else if (finished && n > had) {
        change = { status: 'CURRENT', progress: n }
      }
      if (change) synced = { ...(await anilist.save(Number(b.anilistId), change)), finished }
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
const safeSettings = () => ({ folders: settings.folders, keepSeeding: settings.keepSeeding, omdbKey: Boolean(settings.omdbKey), quality: settings.quality || '1080', jimakuKey: Boolean(settings.jimakuKey), afterFinish: settings.afterFinish || 'keep',
  discord: { on: Boolean(settings.discord?.on), appId: settings.discord?.appId || '' } })
route('GET', '/api/settings', async (req, res) => send(res, 200, safeSettings()))

route('POST', '/api/settings', async (req, res) => {
  const b = await readBody(req)
  for (const kind of ['anime', 'movies', 'manga']) {
    if (typeof b.folders?.[kind] === 'string' && b.folders[kind].trim()) settings.folders[kind] = b.folders[kind].trim()
  }
  if (typeof b.keepSeeding === 'boolean') settings.keepSeeding = b.keepSeeding
  if (['1080', '4k', '720', 'small'].includes(b.quality)) settings.quality = b.quality
  if (b.discord && typeof b.discord === 'object') {
    settings.discord = { ...settings.discord }
    if (typeof b.discord.on === 'boolean') settings.discord.on = b.discord.on
    if (typeof b.discord.appId === 'string') settings.discord.appId = b.discord.appId.replace(/\D/g, '').slice(0, 25)
    if (!settings.discord.on) discord.turnedOff()
  }
  if (typeof b.omdbKey === 'string') settings.omdbKey = omdbKeyOf(b.omdbKey)
  if (typeof b.jimakuKey === 'string') {
    settings.jimakuKey = b.jimakuKey.trim()
    miner.shareJimaku(settings.jimakuKey).then((ok) => { if (ok) { settings.jimakuShared = settings.jimakuKey; saveSettings() } })
  }
  if (['keep', 'delete'].includes(b.afterFinish)) settings.afterFinish = b.afterFinish
  saveSettings()
  send(res, 200, safeSettings())
})

route('GET', '/api/discord', async (req, res) => send(res, 200, await discord.test()))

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
  const metas = await Promise.all(rest.map(([type, id]) => media.meta(type, id).catch(() => null)))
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
  if (req.headers.host !== `127.0.0.1:${port}`) {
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
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port
      miner.setPort(port)
      resolve(port)
    })
  })
}

export async function stopServer() {
  server?.close()
  await torrents.stopAll()
}
