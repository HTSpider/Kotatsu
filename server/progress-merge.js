// Where you are in everything, merged between the PC and the phone app: for each show, film or manga, whichever was
// changed most recently wins. Removing something from Continue watching is remembered (for a month), so the other
// device's copy doesn't bring it back.
import { progress, loadFile, saveFile } from './store.js'

const removed = loadFile('progress-gone.json', {}) // id -> when it was removed (ms)
const MONTH = 30 * 86400000

export function gone() {
  const now = Date.now()
  for (const [id, at] of Object.entries(removed)) if (now - at > MONTH) delete removed[id]
  return removed
}

export function forget(id) {
  removed[id] = Date.now()
  try { saveFile('progress-gone.json', removed) } catch { /* next time */ }
}

// Which place to keep (the user's rule, 2026-11-24): in the same episode or chapter, whichever got further (finished
// counts as furthest), so closing on one device never pulls the other back. On different episodes, the newest wins, so
// going back on purpose (a rewatch from episode 1) isn't undone by the other device.
function theirsWins(theirs, mine) {
  if (theirs.videoId && theirs.videoId === mine.videoId) {
    const place = (p) => (p.finished ? Infinity : Number(p.position) || 0)
    if (place(theirs) !== place(mine)) return place(theirs) > place(mine)
  }
  return (theirs.updated || 0) > (mine.updated || 0)
}

// Takes the other device's progress (and its removals); returns true if anything here changed.
export function mergeProgress(theirs = {}, theirGone = {}) {
  let changed = false
  for (const [id, at] of Object.entries(theirGone || {})) {
    if (!removed[id] || removed[id] < at) removed[id] = at
    if (progress[id] && (progress[id].updated || 0) < at) { delete progress[id]; changed = true }
  }
  for (const [id, entry] of Object.entries(theirs || {})) {
    if (!entry || typeof entry !== 'object' || !/^(tt\d+|al\d+|mg(j|jc)?\d+)$/.test(id)) continue
    if (removed[id] && (entry.updated || 0) < removed[id]) continue
    if (!progress[id] || theirsWins(entry, progress[id])) {
      progress[id] = entry
      changed = true
    }
  }
  try { saveFile('progress-gone.json', removed) } catch { /* next time */ }
  return changed
}
