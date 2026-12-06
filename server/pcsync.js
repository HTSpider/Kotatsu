// The phone app's link with Kotatsu on your PC. The phone works on its own (anywhere, offline too); whenever it can
// reach the PC (home Wi-Fi), the two swap what's changed:
//  - where you are in everything (Continue watching / reading), whichever was most recent wins;
//  - the PC's logins and keys (AniList, Jimaku, OMDb) and quality choice, so there's nothing to set up twice;
//  - lines saved with Save line and speech bubbles saved in the reader, which the PC turns into Anki Card Miner
//    lines (it has ffmpeg, the Japanese OCR and the miner);
//  - a newer version of Kotatsu's screens and server, when the PC has one (used from the next start).
// Only used in the phone app (KOTATSU_PHONE_APP).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app } from 'electron'
import { settings, saveSettings, progress, saveProgress } from './store.js'
import { mergeProgress, gone } from './progress-merge.js'
import { note } from './log.js'
import * as cloud from './cloud.js'

export const enabled = process.env.KOTATSU_PHONE_APP === '1'
const DATA = app.getPath('userData')
const QUEUE = path.join(DATA, 'pc-queue')
const NEXT = path.join(DATA, '..', 'kotatsu-next') // a newer version from the PC, used from the next start
let state = { syncing: false, lastTry: 0, problem: '', update: null }

const link = () => settings.pcLink || null
// A request to Kotatsu on the PC (also used by the remote, server/remote.js). allow: statuses passed back as they are.
// A video on the PC, as a link this phone's player can open over Wi-Fi (the key lets it in without the page's cookie).
export const pcVideo = (key) => (link() ? `${link().address}/raw/${encodeURIComponent(key)}?k=${link().key}` : null)

export async function ask(route, { body, wait = 6000, allow = [] } = {}) {
  const l = link()
  if (!l) throw new Error('Not linked')
  const response = await fetch(l.address + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `kotatsu_phone=${l.key}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(wait),
  })
  if (response.status === 401) throw Object.assign(new Error('Your PC unlinked this phone. Link it again in Settings.'), { unlinked: true })
  if (!response.ok && !allow.includes(response.status)) throw new Error(`Your PC answered ${response.status}`)
  return response
}

// The PC's address changed (the router gave it a new one): the cloud mailbox says where it is now. Used once this phone
// has checked that the Kotatsu there is the one it's linked to.
cloud.handlers.pcAddress = async (address) => {
  const l = link()
  if (!enabled || !l || l.address === address || !/^http:\/\/[\d.]+:\d+$/.test(address)) return
  try {
    const hello = await fetch(`${address}/phone/hello?key=${l.key}`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json())
    if (!hello.linked || (l.id && hello.id !== l.id)) return
    settings.pcLink = { ...l, address }
    saveSettings()
    note(`phone: your PC moved to ${address.replace('http://', '')}`)
    syncNow().catch(() => {})
  } catch { /* not at home: tried again next time */ }
}

// ----- Linking -----

// From the code in Kotatsu's Settings on the PC (http://<address>:8787/?key=...), or its address and 6 digits.
export async function linkWith({ code, address, digits }) {
  let pc
  let key
  const m = /^(http:\/\/[\d.]+:\d+)\/\?key=([0-9a-f]+)$/.exec(String(code || '').trim())
  if (m) {
    [, pc, key] = m
  } else {
    const typed = String(address || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!/^[\d.]+(:\d+)?$/.test(typed) || String(digits || '').replace(/\D/g, '').length !== 6) throw new Error("Type the address and the 6 digits exactly as Kotatsu's Settings on your PC shows them.")
    pc = `http://${typed.includes(':') ? typed : `${typed}:8787`}`
    const r = await fetch(`${pc}/phone/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: String(digits).replace(/\D/g, '') }), signal: AbortSignal.timeout(6000) })
      .catch(() => { throw new Error("Kotatsu on your PC isn't answering. Is it open, with the phone switch on, and is this phone on the same Wi-Fi?") })
    const d = await r.json()
    if (!r.ok) throw new Error(d.error || "That code isn't right.")
    key = d.key
  }
  const hello = await fetch(`${pc}/phone/hello?key=${key}`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json())
    .catch(() => { throw new Error("Kotatsu on your PC isn't answering. Is it open, with the phone switch on, and is this phone on the same Wi-Fi?") })
  if (!hello.linked) throw new Error("That code is out of date. Use the one Kotatsu's Settings on your PC shows now.")
  settings.pcLink = { address: pc, key, id: hello.id, linked: Date.now(), lastSync: 0 }
  saveSettings()
  await syncNow()
  return status()
}

export function unlink() {
  settings.pcLink = null
  saveSettings()
  return status()
}

// A newer copy from the PC is downloaded and waiting to be used (read from what's on disk, so it's never forgotten).
function nextReady() {
  try { return Number(fs.readFileSync(path.join(NEXT, 'built.txt'), 'utf8')) > (Number(process.env.KOTATSU_BUILT) || 0) } catch { return false }
}

export function status() {
  const l = link()
  const waiting = (kind) => { try { return fs.readdirSync(path.join(QUEUE, kind)).filter((n) => n.endsWith('.json')).length } catch { return 0 } }
  return {
    linked: Boolean(l), address: l?.address?.replace(/^http:\/\//, '') || null, lastSync: Math.max(l?.lastSync || 0, cloud.status().lastOk || 0), cloud: cloud.on(),
    lanSync: l?.lastSync || 0, // the last time the PC itself was reached (updates and the remote need this)
    problem: state.problem, lines: waiting('lines'), bubbles: waiting('bubbles'), update: { ...state.update, ready: nextReady() },
    running: Number(process.env.KOTATSU_BUILT) || 0, // which copy of Kotatsu is running (when it was built)
  }
}

// ----- Things saved on the phone for the PC to finish -----

function put(kind, data) {
  const folder = path.join(QUEUE, kind)
  fs.mkdirSync(folder, { recursive: true })
  const name = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  fs.writeFileSync(path.join(folder, `${name}.tmp`), JSON.stringify(data))
  fs.renameSync(path.join(folder, `${name}.tmp`), path.join(folder, `${name}.json`))
}

// Save line on the phone: what's needed for the PC to cut it from the same video (it streams the same torrent).
export function queueLine(job, payload, cue) {
  if (!job.infoHash) return { error: "Only videos from a torrent can be sent to your PC's Anki Card Miner." }
  put('lines', {
    stream: { infoHash: job.infoHash, fileIdx: job.fileIdx, trackers: job.trackers || [] }, kind: job.kind, meta: job.meta || {},
    currentTime: payload.currentTime, title: payload.title, episode: payload.episode, mediaId: payload.mediaId,
    cues: job.cues || { ja: [], en: [] }, savedAt: Date.now(),
  })
  syncSoon()
  return { ok: true, waiting: true, sentence: cue.text.replace(/\n/g, ''), toPc: true }
}

// Save bubble on the phone: the picture goes to the PC, whose Windows reads the Japanese in it.
export function queueBubble(bubble) {
  put('bubbles', { ...bubble, savedAt: Date.now() })
  syncSoon()
  return { waiting: true, toPc: true }
}

function takeQueue(kind, most) {
  const folder = path.join(QUEUE, kind)
  let names = []
  try { names = fs.readdirSync(folder).filter((n) => n.endsWith('.json')).sort().slice(0, most) } catch { return [] }
  return names.map((n) => { try { return { file: path.join(folder, n), data: JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')) } } catch { return null } }).filter(Boolean)
}

// ----- Swapping with the PC -----

// Where you are changed on the phone: the PC hears about it without anyone pressing anything. Finishing an episode or
// chapter goes at once; while watching, at most once a minute (the player saves your place every few seconds).
let lastProgressSync = 0
export function progressChanged(finished) {
  if (!enabled || !link()) return
  if (finished || Date.now() - lastProgressSync > 60000) {
    lastProgressSync = Date.now()
    syncSoon()
  } else {
    // Saved again within the minute: still sent once the minute is up, so the last place you got to always goes.
    clearTimeout(progressChanged.later)
    progressChanged.later = setTimeout(() => progressChanged(true), 60000 - (Date.now() - lastProgressSync))
  }
}

let soon = null
export function syncSoon() {
  cloud.syncSoon()
  clearTimeout(soon)
  soon = setTimeout(() => syncNow().catch(() => {}), 1500)
}

// A swap that starts now (waits for one already running, which may have started before what's needed now).
export async function syncFresh() {
  for (let i = 0; i < 100 && state.syncing; i++) await new Promise((resolve) => setTimeout(resolve, 200))
  return syncNow()
}

export async function syncNow() {
  if (!enabled || !link() || state.syncing) return status()
  state.syncing = true
  state.lastTry = Date.now()
  try {
    // With the cloud mailbox, saved lines and bubbles go through that instead (cloud.js), whether or not the PC is on.
    const lines = cloud.on() ? [] : takeQueue('lines', 20)
    const bubbles = cloud.on() ? [] : takeQueue('bubbles', 5)
    const r = await ask('/api/phone/sync', {
      body: { progress, gone: gone(), lines: lines.map((l) => l.data), bubbles: bubbles.map((b) => b.data), built: Number(process.env.KOTATSU_BUILT) || 0 },
      wait: bubbles.length ? 60000 : 15000,
    })
    const d = await r.json()
    for (const item of [...lines, ...bubbles]) fs.rmSync(item.file, { force: true })
    if (mergeProgress(d.progress, d.gone)) saveProgress()
    cloud.adopt(d.cloud) // the PC's cloud mailbox: from now on the two keep in step even with the PC off
    // The PC's logins and keys: set up once, on the PC.
    let changed = false
    const pc = d.settings || {}
    if (pc.anilist?.token && pc.anilist.token !== settings.anilist?.token) { settings.anilist = pc.anilist; changed = true }
    for (const k of ['jimakuKey', 'omdbKey', 'quality', 'anilistClientId', 'letterboxd']) if (pc[k] && pc[k] !== settings[k]) { settings[k] = pc[k]; changed = true }
    settings.pcLink.lastSync = Date.now()
    saveSettings()
    if (changed) note('phone: took logins and keys from the PC')
    state.problem = ''
    state.update = d.update || null
    if (d.update?.bundle && d.update.bundle.built > (Number(process.env.KOTATSU_BUILT) || 0)) fetchBundle(d.update.bundle).catch((error) => note(`phone: update didn't download: ${error.message}`))
    if (lines.length + bubbles.length) note(`phone: sent ${lines.length} line(s) and ${bubbles.length} bubble(s) to the PC`)
  } catch (error) {
    if (error.unlinked) { settings.pcLink = null; saveSettings() }
    // Away from home (or the PC is off): no problem, it tries again later.
    state.problem = error.unlinked ? error.message : ''
  } finally {
    state.syncing = false
  }
  return status()
}

// A newer version of Kotatsu's screens and server from the PC: downloaded beside the one running, used from the next
// start (the app picks whichever is newest: the one inside the app, or this).
let fetching = false
async function fetchBundle(bundle) {
  if (fetching) return
  try {
    if (Number(fs.readFileSync(path.join(NEXT, 'built.txt'), 'utf8')) >= bundle.built) return // already have it
  } catch { /* none yet */ }
  fetching = true
  const temp = `${NEXT}-download`
  try {
    fs.rmSync(temp, { recursive: true, force: true })
    const files = await (await ask('/phone/bundle')).json()
    for (const f of files) {
      if (f.path.includes('..')) continue
      const data = Buffer.from(await (await ask(`/phone/bundle/file?path=${encodeURIComponent(f.path)}`, { wait: 60000 })).arrayBuffer())
      fs.mkdirSync(path.dirname(path.join(temp, f.path)), { recursive: true })
      fs.writeFileSync(path.join(temp, f.path), data)
    }
    fs.rmSync(NEXT, { recursive: true, force: true })
    fs.renameSync(temp, NEXT)
    note(`phone: downloaded a newer Kotatsu (${bundle.built}); used from the next start`)
  } finally {
    fetching = false
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

if (enabled) {
  setInterval(() => syncNow().catch(() => {}), 2 * 60000)
  setTimeout(() => syncNow().catch(() => {}), 3000)
}
