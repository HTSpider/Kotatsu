// A small diary of how starting each video went (how long each step took, how many people connected),
// in user-data\playback-log.txt. Kept short: only the last few hundred lines.
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

const FILE = path.join(app.getPath('userData'), 'playback-log.txt')
let lines = []
try {
  lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).slice(-400)
} catch { /* first time */ }
let pending = null

export function note(message) {
  const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)}  ${message}`
  if (process.env.KOTATSU_TIMING) console.log(`timing: ${message}`)
  lines.push(line)
  if (lines.length > 500) lines = lines.slice(-400)
  clearTimeout(pending)
  pending = setTimeout(() => fs.writeFile(FILE, lines.join('\n') + '\n', () => {}), 500)
}

// When Kotatsu is too busy to answer pages (a very fast download, say), say so in the log, at most once a minute.
let expected = Date.now() + 1000
let lastBusy = 0
setInterval(() => {
  const late = Date.now() - expected
  expected = Date.now() + 1000
  if (late > 1500 && Date.now() - lastBusy > 60000) {
    lastBusy = Date.now()
    note(`busy: Kotatsu couldn't answer for ${(late / 1000).toFixed(1)}s`)
  }
}, 1000).unref?.()
