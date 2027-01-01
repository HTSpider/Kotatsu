// Small JSON files in user-data: settings, what you've watched and where you're up to, and the downloads list.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

const folder = app.getPath('userData')
fs.mkdirSync(folder, { recursive: true })

function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))
  } catch {
    return fallback
  }
}

function save(name, value) {
  const file = path.join(folder, name)
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2))
  fs.renameSync(file + '.tmp', file)
}

// The big saved copies (AniList's and Cinemeta's answers, 10 to 20 MB): turned into text a few milliseconds at a time and
// written in the background. All at once, scrolling and everything else stood still for a moment each time.
const writing = new Map() // name -> whether it changed again while it was being written
export async function saveBig(name, value) {
  if (writing.has(name)) { writing.set(name, true); return }
  writing.set(name, false)
  const file = path.join(folder, name)
  try {
    const parts = ['{']
    let from = performance.now()
    for (const key of Object.keys(value)) {
      const text = JSON.stringify(value[key])
      if (text === undefined) continue // dropped meanwhile
      parts.push(`${parts.length > 1 ? ',\n' : ''}${JSON.stringify(key)}:${text}`)
      if (performance.now() - from > 4) { await new Promise((r) => setImmediate(r)); from = performance.now() }
    }
    parts.push('}')
    await fs.promises.writeFile(file + '.tmp', parts)
    await fs.promises.rename(file + '.tmp', file)
  } catch { /* next time */ }
  const again = writing.get(name)
  writing.delete(name)
  if (again) return saveBig(name, value)
}

const DEFAULT_SETTINGS = {
  folders: {
    anime: path.join(app.getPath('videos'), 'Kotatsu', 'Anime'),
    movies: path.join(app.getPath('videos'), 'Kotatsu', 'Movies and Shows'),
    manga: path.join(app.getPath('videos'), 'Kotatsu', 'Manga'),
  },
  keepSeeding: false,
}

export const settings = load('settings.json', {})
// Generic small JSON files (e.g. AniList's last answers, kept for when it's down).
export const loadFile = load
export const saveFile = save
// When one was last written, by Kotatsu or by something else.
export const writtenAt = (name) => { try { return fs.statSync(path.join(folder, name)).mtimeMs } catch { return 0 } }
settings.folders = { ...DEFAULT_SETTINGS.folders, ...(settings.folders || {}) }
if (settings.keepSeeding === undefined) settings.keepSeeding = DEFAULT_SETTINGS.keepSeeding
export const saveSettings = () => save('settings.json', settings)

// One entry per movie or show: { id, type, name, poster, background, logo, season, episode, position, duration, updated }
export const progress = load('progress.json', {})
export const saveProgress = () => save('progress.json', progress)

// Downloads that should carry on after a restart.
export const downloads = load('downloads.json', [])
export const saveDownloads = () => save('downloads.json', downloads)
