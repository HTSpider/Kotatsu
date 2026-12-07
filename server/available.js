// Movies and shows with no sources at all (nothing on Torrentio yet, or only cam copies) are left out of lists:
// there's no point showing a poster that can't play. Each title is checked once and the answer kept for a while
// (a "none" only for half a day, since new releases get sources soon). Shows are checked by their first episode.
// Torrentio turns away more than about two lookups a second (and Play needs it too), so titles are looked up one at a
// time, a little apart, in the background; the newest list asked for goes first. A title not checked yet stays in.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import * as media from './media.js'

const FILE = path.join(app.getPath('userData'), 'availability.json')
const HAS_FOR = 3 * 86400000
const NONE_FOR = 12 * 3600000
const GAP = 1100 // between lookups
const BACK_OFF = 30000 // after Torrentio says "too many"
let known = {}
try { known = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {} } catch {}
let saveTimer = null
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFile(FILE, JSON.stringify(known), () => {}), 2000) }

const checkable = (m) => /^tt\d+$/.test(String(m?.id || '')) && (m.type === 'movie' || m.type === 'series')
function answer(id) {
  const k = known[id]
  if (!k || Date.now() - k.at > (k.has ? HAS_FOR : NONE_FOR)) return undefined
  return k.has
}

let queue = [] // { id, type }
let running = false
const waitFor = (ms) => new Promise((r) => setTimeout(r, ms))
async function work() {
  if (running) return
  running = true
  while (queue.length) {
    while (Date.now() < heldUntil) await waitFor(heldUntil - Date.now())
    const m = queue.shift()
    if (answer(m.id) !== undefined) continue
    try {
      const list = await media.streams(m.type, m.type === 'series' ? `${m.id}:1:1` : m.id)
      known[m.id] = { has: list.length > 0, at: Date.now() }
      saveSoon()
      await waitFor(GAP)
    } catch (error) {
      // Too many lookups (or no internet): this one goes back in line and everything waits a while.
      queue.push(m)
      await waitFor(/429/.test(error.message) ? BACK_OFF : GAP * 5)
    }
  }
  running = false
}

// Play and the Sources panel need Torrentio more than this does: the checks stand aside for a little while.
let heldUntil = 0
export const standAside = (ms = 8000) => { heldUntil = Math.max(heldUntil, Date.now() + ms) }

// The list without titles known to have no sources. Ones not checked yet are put in line (ahead of older lists) and
// stay in for now; they're gone next time the list is shown if they have none. Nothing waits for the checks.
export function withSources(list) {
  if (!Array.isArray(list)) return list
  const unknown = list.filter((m) => checkable(m) && answer(m.id) === undefined)
  if (unknown.length) {
    const ids = new Set(unknown.map((m) => m.id))
    queue = [...unknown.map((m) => ({ id: m.id, type: m.type })), ...queue.filter((m) => !ids.has(m.id))].slice(0, 2000)
    work()
  }
  return list.filter((m) => !checkable(m) || answer(m.id) !== false)
}

// Which of these titles are known to have no sources (the page takes their posters away once the checks get to them).
export const without = (ids) => ids.filter((id) => answer(id) === false)
// A lookup made anyway (the Sources panel, Play): its answer is kept too. Shows only count from their first episode.
export function heard(id, count) {
  if (!/^tt\d+(:1:1)?$/.test(id)) return
  known[id.split(':')[0]] = { has: count > 0, at: Date.now() }
  saveSoon()
}
