// The cloud mailbox: how the PC and the phone app stay in step without being on at the same time (the user chose
// this, 2026-11-12). Each device drops what's changed into your own Supabase project (the same table Kaizen uses, in a
// vault of Kotatsu's own), encrypted with a key only your devices have, and picks up the other's whenever it opens,
// comes back, or every couple of minutes. What goes through it:
//  - where you are in everything (Continue watching / reading), whichever is newest wins;
//  - the PC's logins and keys, for the phone;
//  - lines and bubbles saved on the phone, for the PC to make into Anki Card Miner lines.
// Set up by itself on the PC when Kaizen's Supabase is found next to Kotatsu (or from Settings), and handed to the
// phone the first time it links with the PC.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import { settings, saveSettings, progress, saveProgress } from './store.js'
import { mergeProgress, gone } from './progress-merge.js'
import * as seen from './seen.js'
import * as planning from './planning.js'
import * as recs from './recs.js'
import { note } from './log.js'
import * as phoneDoor from './phone.js'

const phoneApp = process.env.KOTATSU_PHONE_APP === '1'
// Test copies of Kotatsu never use your real cloud: they don't set it up by themselves, never share your AniList login,
// and only sync at all when pointed at a test mailbox by hand (KOTATSU_CLOUD_TEST).
const TEST_COPY = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
const TESTING = TEST_COPY && !process.env.KOTATSU_CLOUD_TEST
const HERE = path.dirname(fileURLToPath(import.meta.url))
const QUEUE = path.join(app.getPath('userData'), 'pc-queue') // the phone's saved lines and bubbles (pcsync.js writes it)
const state = { running: null, lastOk: 0, problem: '' }

// What the PC does with things the phone saved (set by server.js).
export const handlers = { lines: null, bubbles: null, pcAddress: null, problems: null }

// The phone: a player problem, carried to the PC through the mailbox (works away from home Wi-Fi too).
export function queueProblem(line) {
  if (!phoneApp) return
  const folder = path.join(QUEUE, 'problems')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`), JSON.stringify({ at: Date.now(), line }))
  syncSoon()
}

export const on = () => Boolean(settings.cloud?.url && settings.cloud?.anon && settings.cloud?.vault && settings.cloud?.key)

// ----- Encryption: AES-256-GCM, iv + ciphertext + tag -----
function seal(value) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(settings.cloud.key, 'base64'), iv)
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()])
  return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64')
}
function unseal(blob) {
  const all = Buffer.from(blob, 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(settings.cloud.key, 'base64'), all.subarray(0, 12))
  d.setAuthTag(all.subarray(all.length - 16))
  return JSON.parse(Buffer.concat([d.update(all.subarray(12, all.length - 16)), d.final()]).toString('utf8'))
}

async function rest(route, { method = 'GET', body } = {}) {
  const c = settings.cloud
  const r = await fetch(`${c.url.replace(/\/+$/, '')}/rest/v1/${route}`, {
    method,
    headers: { apikey: c.anon, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  if (!r.ok) throw new Error(r.status === 401 ? 'Supabase refused the key.' : `Supabase answered ${r.status}`)
  return method === 'GET' ? r.json() : null
}

// ----- Setting it up -----

// The PC: Kaizen syncs through your Supabase; Kotatsu uses the same project, in a vault of its own.
function readKaizen() {
  const db = path.join(HERE, '..', '..', 'Kaizen', 'data', 'kaizen.db')
  if (!fs.existsSync(db)) return Promise.resolve(null)
  const copy = path.join(os.tmpdir(), `kotatsu-kaizen-${Date.now()}.db`)
  fs.copyFileSync(db, copy)
  try { fs.copyFileSync(`${db}-wal`, `${copy}-wal`) } catch { /* no recent changes waiting */ }
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(HERE, 'read-kaizen.cjs'), copy], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20000, windowsHide: true }, (error, stdout) => {
      for (const f of [copy, `${copy}-wal`, `${copy}-shm`]) fs.rmSync(f, { force: true })
      try { resolve(error ? null : JSON.parse(stdout)) } catch { resolve(null) }
    })
  })
}

export async function setUp({ url, anon } = {}) {
  if (!url || !anon) ({ url, anon } = (await readKaizen()) || {})
  if (!url || !anon) throw new Error('No Supabase project found. Enter its Project URL and publishable key.')
  const before = settings.cloud
  settings.cloud = {
    url: String(url).trim().replace(/\/+$/, ''), anon: String(anon).trim(),
    vault: before?.vault || `kotatsu-${crypto.randomBytes(12).toString('hex')}`,
    key: before?.key || crypto.randomBytes(32).toString('base64'),
    device: before?.device || crypto.randomBytes(6).toString('hex'), pulled: 0, pushedAt: 0,
  }
  try {
    await rest('kaizen_sync?select=id&limit=1')
  } catch (error) {
    settings.cloud = before || null
    throw error
  }
  saveSettings()
  note('cloud: set up')
  syncSoon()
  return status()
}

// The phone: given the mailbox by the PC when they link (everything but this device's own place in it).
export function adopt(c) {
  if (!c?.url || !c.anon || !c.vault || !c.key) return
  if (settings.cloud?.vault === c.vault && settings.cloud?.key === c.key) return
  settings.cloud = { url: c.url, anon: c.anon, vault: c.vault, key: c.key, device: settings.cloud?.device || crypto.randomBytes(6).toString('hex'), pulled: 0, pushedAt: 0 }
  saveSettings()
  note("cloud: joined the PC's mailbox")
  syncSoon()
}
// What the PC hands the phone when they link.
// Never from a test copy: its settings are a copy of yours, so a test phone would join your real mailbox.
export const forPhone = () => (on() && !TEST_COPY ? { url: settings.cloud.url, anon: settings.cloud.anon, vault: settings.cloud.vault, key: settings.cloud.key } : null)

export const status = () => ({ on: on(), lastOk: state.lastOk, problem: state.problem })

// ----- Dropping off and picking up -----

// Other settings an add-on wants on the phone too (by name), shared the same way.
const extraShared = new Set()
export const shareSetting = (key) => extraShared.add(key)
const settingsToShare = () => ({ anilist: TEST_COPY ? null : settings.anilist || null, anilistClientId: settings.anilistClientId || '', jimakuKey: settings.jimakuKey || '', omdbKey: settings.omdbKey || '', tmdbKey: settings.tmdbKey || '', quality: settings.quality || '', letterboxd: settings.letterboxd || '',
  pcAddress: TEST_COPY ? '' : phoneDoor.lanAddress(), ...Object.fromEntries([...extraShared].map((k) => [k, settings[k] || ''])) })

function queued(kind) {
  if (!phoneApp) return []
  const folder = path.join(QUEUE, kind)
  let names = []
  try { names = fs.readdirSync(folder).filter((n) => n.endsWith('.json')).sort().slice(0, 20) } catch { return [] }
  return names.map((n) => { try { return { file: path.join(folder, n), data: JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')) } } catch { return null } }).filter(Boolean)
}

async function push() {
  const c = settings.cloud
  const since = c.pushedAt || 0
  const now = Date.now()
  const out = {}
  const changed = Object.fromEntries(Object.entries(progress).filter(([, p]) => (p.updated || 0) > since))
  if (Object.keys(changed).length) out.progress = changed
  const removed = Object.fromEntries(Object.entries(gone()).filter(([, at]) => at > since))
  if (Object.keys(removed).length) out.gone = removed
  const marks = seen.marksSince(since)
  if (Object.keys(marks).length) out.seen = marks
  const planned = planning.since(since)
  if (Object.keys(planned).length) out.planning = planned
  if (seen.filmsMark() !== c.filmsMark && seen.allFilms().length) { out.films = seen.allFilms(); c.filmsMark = seen.filmsMark() }
  if (!phoneApp && recs.pickMark() !== c.pickMark) { out.picks = recs.picks(); c.pickMark = recs.pickMark() }
  // The PC's logins and keys, whenever they change.
  if (!phoneApp) {
    const share = settingsToShare()
    const mark = crypto.createHash('sha256').update(JSON.stringify(share)).digest('hex').slice(0, 16)
    if (mark !== c.sharedMark) { out.settings = share; c.sharedMark = mark }
  }
  const lines = queued('lines')
  if (lines.length) out.lines = lines.map((l) => l.data)
  const problems = queued('problems')
  if (problems.length) out.problems = problems.map((p) => p.data)
  if (Object.keys(out).length) await rest('kaizen_sync', { method: 'POST', body: { vault: c.vault, device: c.device, blob: seal(out) } })
  for (const l of [...lines, ...problems]) fs.rmSync(l.file, { force: true })
  // Bubbles are pictures: one at a time, so each stays well under the size Supabase takes.
  for (const b of queued('bubbles')) {
    await rest('kaizen_sync', { method: 'POST', body: { vault: c.vault, device: c.device, blob: seal({ bubbles: [b.data] }) } })
    fs.rmSync(b.file, { force: true })
  }
  c.pushedAt = now
}

async function pull() {
  const c = settings.cloud
  let changed = false
  for (let round = 0; round < 50; round++) {
    const rows = await rest(`kaizen_sync?select=id,device,blob&vault=eq.${encodeURIComponent(c.vault)}&id=gt.${Number(c.pulled) || 0}&order=id.asc&limit=100`)
    for (const row of rows) {
      c.pulled = row.id
      if (row.device === c.device) continue
      let got
      try { got = unseal(row.blob) } catch { continue } // not readable with this key
      if (mergeProgress(got.progress, got.gone)) changed = true
      seen.takeMarks(got.seen)
      planning.take(got.planning)
      seen.takeFilms(got.films)
      recs.takePicks(got.picks)
      if (phoneApp && got.settings) {
        const pc = got.settings
        if (pc.anilist?.token && pc.anilist.token !== settings.anilist?.token) settings.anilist = pc.anilist
        for (const k of ['jimakuKey', 'omdbKey', 'tmdbKey', 'quality', 'anilistClientId', ...extraShared]) if (pc[k]) settings[k] = pc[k]
        if (pc.pcAddress) handlers.pcAddress?.(pc.pcAddress)
        if (pc.letterboxd && pc.letterboxd !== settings.letterboxd) { settings.letterboxd = pc.letterboxd; seen.refresh({ force: true }).catch(() => {}) }
      }
      if (!phoneApp && got.lines?.length) handlers.lines?.(got.lines)
      if (!phoneApp && got.problems?.length) handlers.problems?.(got.problems)
      if (!phoneApp && got.bubbles?.length) for (const b of got.bubbles) await handlers.bubbles?.(b)
    }
    if (rows.length < 100) break
  }
  if (changed) saveProgress()
}

export function syncNow() {
  if (!on() || TESTING) return Promise.resolve(status())
  if (!state.running) {
    state.running = (async () => {
      try {
        await pull()
        await push()
        state.lastOk = Date.now()
        state.problem = ''
      } catch (error) {
        // No internet: no problem, it tries again later.
        state.problem = /fetch failed|no internet|abort|timeout/i.test(error.message) ? '' : error.message
      } finally {
        saveSettings()
        state.running = null
      }
      return status()
    })()
  }
  return state.running
}

let soon = null
export function syncSoon(wait = 1500) {
  clearTimeout(soon)
  soon = setTimeout(() => syncNow().catch(() => {}), wait)
}

// Where you are changed: dropped off without anyone pressing anything (finishing at once; while watching, at most
// once a minute, since the player saves your place every few seconds).
let lastProgress = 0
export function progressChanged(finished) {
  if (!on()) return
  if (finished || Date.now() - lastProgress > 60000) {
    lastProgress = Date.now()
    syncSoon()
  } else {
    // Saved again within the minute: still sent once the minute is up, so the last place you got to always goes.
    clearTimeout(progressChanged.later)
    progressChanged.later = setTimeout(() => progressChanged(true), 60000 - (Date.now() - lastProgress))
  }
}

// Opening Kotatsu checks the mailbox, and so does every couple of minutes while it's open. The PC sets itself up the
// first time it finds Kaizen's Supabase.
if (!TESTING) {
  setTimeout(async () => {
    if (!on() && !phoneApp && !TEST_COPY) await setUp().catch(() => {})
    syncNow().catch(() => {})
  }, 4000)
  setInterval(() => syncNow().catch(() => {}), 2 * 60000)
}
