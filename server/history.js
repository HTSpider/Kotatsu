// History: what you've watched and read lately, one line per episode, film or chapter (Continue watching keeps only
// where you are in each title). Kept on this device, the newest 2000. What another device saved (the phone, through
// the link or the cloud mailbox) comes in through progress, so the list also takes in progress it hasn't seen.
import { loadFile, saveFile, progress } from './store.js'

const MAX = 2000
const saved = loadFile('history.json', { lines: [], gone: {} })
const history = Array.isArray(saved.lines) ? saved.lines : []
// Lines you took out (key -> when): they don't come back from progress unless you watch or read them again.
const gone = saved.gone && typeof saved.gone === 'object' ? saved.gone : {}
let saveLater = null
const store = () => {
  clearTimeout(saveLater)
  saveLater = setTimeout(() => saveFile('history.json', { lines: history, gone }), 1500)
}

// One line from a progress record (what's kept is what the page needs to draw it and open it again).
const line = (p) => ({
  key: `${p.id}|${p.videoId || ''}`, id: p.id, type: p.type, name: p.name, english: p.english || null, poster: p.poster || null,
  background: p.background || null, anilistId: p.anilistId ?? null, videoId: p.videoId || null, season: p.season ?? null,
  episode: p.episode ?? null, episodeName: p.episodeName || '', position: Number(p.position) || 0, duration: Number(p.duration) || 0,
  finished: Boolean(p.finished), at: Number(p.updated) || Date.now(),
})

// Called whenever something is saved: the same episode or chapter again moves to the top (one line each).
export function note(p) {
  if (!p?.id) return
  const fresh = line(p)
  const at = history.findIndex((h) => h.key === fresh.key)
  if (at >= 0) history.splice(at, 1)
  delete gone[fresh.key]
  history.unshift(fresh)
  if (history.length > MAX) history.length = MAX
  store()
}

// Newest first. Progress from other devices (or from before History existed) that isn't in it yet joins it.
export function list() {
  const have = new Map(history.map((h) => [h.key, h]))
  let added = false
  for (const p of Object.values(progress)) {
    const fresh = line(p)
    const old = have.get(fresh.key)
    if ((old && old.at >= fresh.at) || (gone[fresh.key] && gone[fresh.key] >= fresh.at)) continue
    if (old) Object.assign(old, fresh)
    else { history.push(fresh); have.set(fresh.key, fresh) }
    added = true
  }
  if (added) {
    history.sort((a, b) => b.at - a.at)
    if (history.length > MAX) history.length = MAX
    store()
  }
  return history
}

// Taking lines out: one line, or everything of one title.
export function remove({ key, id }) {
  const before = history.length
  for (let i = history.length - 1; i >= 0; i--) {
    if ((key && history[i].key === key) || (id && !key && history[i].id === id)) { gone[history[i].key] = history[i].at; history.splice(i, 1) }
  }
  if (history.length !== before) store()
}
export function clear() {
  for (const h of history) gone[h.key] = h.at
  for (const p of Object.values(progress)) gone[line(p).key] = Number(p.updated) || Date.now()
  history.length = 0
  store()
}
