// Whether a game or video fills a screen, for work that waits until it doesn't. Watched only while such work runs.
// Kotatsu's own window counts only while a video plays in it: reading manga full screen is no reason to wait.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'fullscreen.ps1')

// The player says every second whether it's paused (/api/now).
let playedAt = 0
export const videoIs = (paused) => { playedAt = paused ? 0 : Date.now() }
const playing = () => Date.now() - playedAt < 5000

const start = () => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Own', String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })

// { full, stop }. full() is true or false, and fails when Windows can't say.
export function watchScreen(run = start) {
  const child = run()
  let now = null
  const first = new Promise((resolve) => {
    const timer = setTimeout(resolve, 15000)
    const answered = () => { clearTimeout(timer); resolve() }
    const gone = () => { now = null; answered() }
    child.stdout.on('data', (d) => {
      const last = String(d).trim().slice(-1) // a number on each line: see the script
      if (last) { now = last; answered() }
    })
    child.on('error', gone)
    child.on('exit', gone)
  })
  return {
    full: async () => {
      await first
      if (now === null) throw new Error("Windows didn't say whether something is full screen.")
      return now === '1' || (now === '2' && playing())
    },
    stop: () => child.kill(),
  }
}
