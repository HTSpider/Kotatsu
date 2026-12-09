// Planning: movies, shows and web novels you want to watch later (the bookmark on a poster or a title page). Shown on Home and
// Film & TV until you start one (then it's in Continue watching) or mark it seen. Goes to your other device through
// the cloud mailbox, newest change wins; taking one off is remembered so the other device takes it off too.
import { loadFile, saveFile } from './store.js'

const FILE = 'planning.json'
const ID = /^(tt\d+|wn-[a-z0-9-]{1,100})$/
// id -> { on, at, item: { id, type, name, poster, background, logo, year } }
const data = loadFile(FILE, {})
const save = () => saveFile(FILE, data)

const clean = (m) => ({
  id: String(m.id), type: String(m.id).startsWith('wn-') ? 'webnovel' : m.type === 'series' ? 'series' : 'movie', name: String(m.name || '').slice(0, 300),
  poster: m.poster || '', background: m.background || '', logo: m.logo || '', year: m.year ? String(m.year).slice(0, 12) : '',
})

export const isPlanned = (id) => Boolean(data[id]?.on)

// Newest first.
export const list = () => Object.values(data).filter((e) => e.on && e.item).sort((a, b) => b.at - a.at).map((e) => ({ ...e.item, at: e.at }))

export function set(item, on) {
  if (!ID.test(String(item?.id))) throw new Error('Unknown title')
  data[item.id] = on ? { on: true, at: Date.now(), item: clean(item) } : { on: false, at: Date.now() }
  save()
}

// Started watching it or marked it seen: it's done being planned.
export function done(id) {
  if (!isPlanned(id)) return false
  data[id] = { on: false, at: Date.now() }
  save()
  return true
}

// For the cloud mailbox.
export const since = (t) => Object.fromEntries(Object.entries(data).filter(([, e]) => e.at > t))
export function take(entries) {
  let changed = false
  for (const [id, e] of Object.entries(entries || {})) {
    if (!ID.test(id) || typeof e?.at !== 'number' || e.at <= (data[id]?.at || 0)) continue
    data[id] = e.on && e.item ? { on: true, at: e.at, item: clean(e.item) } : { on: false, at: e.at }
    changed = true
  }
  if (changed) save()
  return changed
}
