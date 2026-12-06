// A diary of how starting each video went (how long each step took, how many people connected), downloads,
// deletes and problems, in user-data\playback-log.txt. New lines are added to the end of the file; it's trimmed
// to the newest ~1 MB when Kotatsu opens (several days of watching).
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

const FILE = path.join(app.getPath('userData'), 'playback-log.txt')
const KEEP = 1024 * 1024
try {
  if (fs.statSync(FILE).size > KEEP * 2) {
    const tail = fs.readFileSync(FILE, 'utf8').slice(-KEEP)
    fs.writeFileSync(FILE, tail.slice(tail.indexOf('\n') + 1))
  }
} catch { /* first time */ }
let waiting = []
let pending = null

export function note(message) {
  const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)}  ${message}`
  if (process.env.KOTATSU_TIMING) console.log(`timing: ${message}`)
  waiting.push(line)
  if (pending) return
  pending = setTimeout(() => {
    const text = waiting.join('\n') + '\n'
    waiting = []
    pending = null
    fs.appendFile(FILE, text, () => {})
  }, 500)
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
