// Talks to Anki Card Miner the same way its Seanime plugin does: the same port and the same messages.
// /status every second while something plays, /save when Save line is pressed, /japanese for Japanese subtitles.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { app, shell } from 'electron'
import * as player from './player.js'

// (KOTATSU_MINER points test runs somewhere else, so they never save into the real one.)
const MINER = process.env.KOTATSU_MINER || 'http://127.0.0.1:8770'
// Lines saved while Anki Card Miner is closed wait in this folder; it adds them the next time it opens.
// (Test copies of Kotatsu keep theirs to themselves.)
const QUEUE = process.env.ANKI_CARD_MINER_QUEUE
  || (process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW || !process.env.LOCALAPPDATA
    ? path.join(app.getPath('userData'), 'miner-queue')
    : path.join(process.env.LOCALAPPDATA, 'AnkiCardMiner', 'queue'))

async function post(route, body, timeout = 5000) {
  const response = await fetch(MINER + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  return response.json()
}

// The requests about an episode's words (words.js). `closed`: Anki Card Miner isn't open. `old`: it's a version from
// before it had them, which answers 404. `dropped`: given up on with `drop`, a signal.
export async function words(route, body, timeout, drop = null) {
  const limit = AbortSignal.timeout(timeout)
  try {
    const response = await fetch(MINER + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: drop ? AbortSignal.any([limit, drop]) : limit,
    })
    if (response.status === 404) return { error: "This Anki Card Miner can't do that yet.", old: true }
    return await response.json()
  } catch (error) {
    if (drop?.aborted) return { error: 'Not needed any more.', dropped: true }
    if (error.name === 'TimeoutError') return { error: 'Anki Card Miner took too long to answer.' }
    return { error: "Anki Card Miner isn't open.", closed: true }
  }
}

// Opens Anki's own window on one card, as View in Anki does in Anki Card Miner. (A test copy asks its made-up one.)
const ANKI = process.env.KOTATSU_MINER ? `${MINER}/anki` : 'http://127.0.0.1:8765'
export async function viewCard(note) {
  try {
    const response = await fetch(ANKI, { method: 'POST', body: JSON.stringify({ action: 'guiBrowse', version: 6, params: { query: `nid:${Number(note)}` } }), signal: AbortSignal.timeout(20000) })
    const { error } = await response.json()
    return error ? { error: `Anki couldn't show the card: ${error}` } : { ok: true }
  } catch {
    return { error: 'Open Anki to see the card.' }
  }
}

// Whether something is listening on the miner's port, in a few ms when it is. Windows takes about 2 seconds to say
// nobody is there, so no answer within 0.2 s counts as closed.
export function isOpen() {
  const { hostname, port: minerPort } = new URL(MINER)
  return new Promise((resolve) => {
    const socket = net.connect(Number(minerPort), hostname)
    const timer = setTimeout(() => { socket.destroy(); resolve(false) }, 200)
    socket.once('connect', () => { clearTimeout(timer); socket.end(); resolve(true) })
    socket.on('error', () => { clearTimeout(timer); resolve(false) })
  })
}

// ----- Opening it -----

// Its shortcut in the Start menu (its set-up makes one), if what that points at is still there. No path is kept in Kotatsu.
export function findLink(folders = [app.getPath('appData'), process.env.ProgramData], targetOf = (link) => shell.readShortcutLink(link).target) {
  for (const folder of folders.filter(Boolean)) {
    const link = path.join(folder, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Anki Card Miner.lnk')
    try { if (fs.existsSync(link) && fs.existsSync(targetOf(link))) return link } catch { /* not one that can be read */ }
  }
  return null
}
// Tests put their own in place of these two, and with a made-up miner (KOTATSU_MINER) the real one is never found.
export const program = {
  find: () => (process.env.KOTATSU_MINER ? null : findLink()),
  // Minimised, and without taking the keyboard (the 7) from a video that's playing.
  start: (link) => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(New-Object -ComObject Shell.Application).ShellExecute($env:KOTATSU_OPEN, '', '', 'open', 7)"],
      { env: { ...process.env, KOTATSU_OPEN: link }, windowsHide: true, timeout: 20000 }, (error) => (error ? reject(error) : resolve()))
  }),
}
let startedAt = 0
// Starts it if it's closed, once, however often it's asked. Only ever the one found above: nothing can be passed in.
export async function openProgram() {
  if (await isOpen()) return { open: true }
  const link = program.find()
  if (!link) return { error: "Anki Card Miner wasn't found on this PC." }
  if (Date.now() - startedAt > 30000) {
    startedAt = Date.now()
    try { await program.start(link) } catch { startedAt = 0; return { error: "Anki Card Miner couldn't be opened." } }
  }
  return { open: false }
}

let port = 0
export const setPort = (p) => { port = p }

// What the miner needs to know. `path` is given for files that are fully on this PC. While streaming, the miner gets
// a link to the video here instead (its ffmpeg cuts the clip from that) and a link to the subtitle lines the player has.
export function playing(job, currentTime, paused) {
  const meta = job.meta || {}
  const onDisk = job.done && job.filePath
  return {
    currentTime,
    paused,
    seenAt: Date.now(),
    playbackType: 'kotatsu',
    path: onDisk ? job.filePath : null,
    streamUrl: !onDisk && port ? `http://127.0.0.1:${port}/raw/${job.key}` : null,
    // The Japanese and English lines Kotatsu is showing (for streams, and for files on your PC too, so cards get both).
    subsUrl: port ? `http://127.0.0.1:${port}/api/miner-subs/${job.key}` : null,
    hasJapanese: Boolean(job.cues?.ja?.length),
    subtitleShift: Number(job.subShift) || 0, // the timing set in Kotatsu's player, so saved lines match what you saw
    hasEnglish: Boolean(job.cues?.en?.length),
    mediaId: meta.anilistId || null,
    title: meta.name || job.title || null,
    episode: meta.episode ?? null,
  }
}

export async function status(payload) {
  try {
    const reply = await post('/status', payload)
    return { connected: true, messages: reply.messages || [] }
  } catch {
    return { connected: false, messages: [] }
  }
}

export async function saveLine(payload) {
  try {
    await post('/save', payload)
    return { ok: true }
  } catch {
    return { error: "Anki Card Miner isn't open.", closed: true }
  }
}

// The same choice of line Anki Card Miner makes: the one showing now (the newest, if a sign overlaps it), or the one
// that ended in the last 2.5 seconds.
export function lineAt(cues, t, grace = 2.5) {
  const showing = cues.filter((c) => c.start <= t && t <= c.end)
  if (showing.length) return showing.reduce((a, b) => (b.start > a.start ? b : a))
  const ended = cues.filter((c) => c.end < t && t <= c.end + grace)
  return ended.length ? ended.reduce((a, b) => (b.end > a.end ? b : a)) : null
}
export function linesBetween(cues, start, end) {
  const texts = cues.filter((c) => c.start < end && c.end > start && Math.min(end, c.end) - Math.max(start, c.start) >= 0.2).map((c) => c.text.replace(/\n/g, ' '))
  return [...new Set(texts)].join(' ')
}

function putInQueue(name, data) {
  fs.mkdirSync(QUEUE, { recursive: true })
  // Written under another name first, so Anki Card Miner never reads half a file.
  fs.writeFileSync(path.join(QUEUE, `${name}.tmp`), JSON.stringify(data))
  fs.renameSync(path.join(QUEUE, `${name}.tmp`), path.join(QUEUE, `${name}.json`))
}

// Anki Card Miner isn't open: Kotatsu cuts a short clip of the line itself and keeps it, with the lines around it, for
// Anki Card Miner to turn into a saved line when it next opens (the video may be gone by then).
const queued = new Set()
export async function queueLine(job, payload, input, info) {
  const ja = job.cues?.ja || []
  const en = job.cues?.en || []
  if (!ja.length) return { error: 'No Japanese subtitles found for this episode.' }
  const cue = lineAt(ja, payload.currentTime)
  if (!cue) return { error: "Nobody is talking right now, so there's no line to save." }
  const sentence = cue.text.replace(/\n/g, '')
  const mark = `${payload.title}|${payload.episode}|${cue.start.toFixed(2)}`
  if (queued.has(mark)) return { error: `Already saved: ${sentence}` }
  queued.add(mark)
  try {
    const at = ja.indexOf(cue)
    // 20 seconds either side, so Previous / Next line still work later (the episode may be gone by then).
    const clipStart = Math.max(cue.start - 20, 0)
    const length = Math.min(cue.end + 20 - clipStart, 120)
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    fs.mkdirSync(QUEUE, { recursive: true })
    const japaneseTrack = (info?.audio || []).find((a) => /^(jpn|ja|jp)$/.test(a.language))
    const audio = info?.audio?.length ? (japaneseTrack || info.audio[0]).n : null
    if (!await player.cutClip(input, clipStart, length, audio, path.join(QUEUE, `${name}.mkv`))) {
      queued.delete(mark)
      return { error: "Couldn't keep the line for Anki Card Miner." }
    }
    putInQueue(name, {
      kind: 'line', clip: `${name}.mkv`,
      cue: { start: cue.start - clipStart, end: cue.end - clipStart, text: cue.text },
      previousEnd: at > 0 ? ja[at - 1].end - clipStart : null,
      nextStart: at + 1 < ja.length ? ja[at + 1].start - clipStart : null,
      english: linesBetween(en, cue.start, cue.end),
      japanese: ja, englishLines: en,
      video: payload.path || payload.streamUrl || null, start: cue.start,
      title: payload.title, episode: payload.episode, mediaId: payload.mediaId, savedAt: payload.savedAt || Date.now(),
      clipFrom: clipStart, clipLength: length,
    })
    return { ok: true, waiting: true, sentence }
  } catch (error) {
    queued.delete(mark)
    return { error: `Couldn't keep the line for Anki Card Miner: ${error.message}` }
  }
}

// A speech bubble saved in the manga reader while Anki Card Miner is closed.
export function queueManga(payload) {
  try {
    putInQueue(`${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, { kind: 'manga', ...payload, savedAt: Date.now() })
    return { waiting: true, sentence: String(payload.text || '').replace(/\n/g, '') }
  } catch (error) {
    return { error: `Couldn't keep the bubble for Anki Card Miner: ${error.message}` }
  }
}

// The Jimaku key saved in Kotatsu, shared so Anki Card Miner uses the same one.
export async function shareJimaku(key) {
  try {
    return (await post('/jimaku', { key })).ok === true
  } catch {
    return false
  }
}

export const shareGoal = (goal) => post('/goal', { goal })
export async function manga(payload) {
  try {
    return await post('/manga', payload, 15000)
  } catch {
    return { error: "Anki Card Miner isn't open.", closed: true }
  }
}

export async function japanese(payload) {
  try {
    return await post('/japanese', payload, 60000)
  } catch {
    return { error: "Anki Card Miner isn't open." }
  }
}
