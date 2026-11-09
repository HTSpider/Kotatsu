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
settings.folders = { ...DEFAULT_SETTINGS.folders, ...(settings.folders || {}) }
if (settings.keepSeeding === undefined) settings.keepSeeding = DEFAULT_SETTINGS.keepSeeding
export const saveSettings = () => save('settings.json', settings)

// One entry per movie or show: { id, type, name, poster, background, logo, season, episode, position, duration, updated }
export const progress = load('progress.json', {})
export const saveProgress = () => save('progress.json', progress)

// Downloads that should carry on after a restart.
export const downloads = load('downloads.json', [])
export const saveDownloads = () => save('downloads.json', downloads)
