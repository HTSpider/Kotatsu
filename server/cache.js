// "Clear cache" in Settings: what Kotatsu keeps only to be quicker, and can make again whenever it's needed.
// Never touched: your downloads, and Japanese volumes taken out of an all-in-one download (raw-pages\bundle-…), which
// are the volumes themselves.
import fs from 'node:fs'
import path from 'node:path'
import { app, session } from 'electron'
import * as torrents from './torrents.js'

const DATA = app.getPath('userData')
const STREAM = path.join(DATA, 'stream-cache')
const OPENED = path.join(DATA, 'raw-pages')
const SUBS = path.join(DATA, 'subs-temp')

function sizeOf(p) {
  try {
    const st = fs.statSync(p)
    if (!st.isDirectory()) return st.size
    return fs.readdirSync(p).reduce((n, name) => n + sizeOf(path.join(p, name)), 0)
  } catch {
    return 0
  }
}

// What can go: [path] (streaming leftovers not in use, opened volume pages, subtitle extracts).
async function clearable() {
  const inUse = await torrents.cachePathsInUse()
  const busy = (p) => inUse.some((u) => u === p || u.startsWith(p + path.sep) || p.startsWith(u + path.sep))
  const list = (dir, keep = () => false) => {
    try {
      return fs.readdirSync(dir).map((name) => path.join(dir, name)).filter((p) => !keep(p))
    } catch {
      return []
    }
  }
  return [
    ...list(STREAM, (p) => busy(p) || path.basename(p) === 'peek'),
    ...list(path.join(STREAM, 'peek'), busy),
    ...list(OPENED, (p) => path.basename(p).startsWith('bundle-')),
    ...list(SUBS),
  ]
}

export async function sizes() {
  const files = (await clearable()).reduce((n, p) => n + sizeOf(p), 0)
  const pictures = await session.defaultSession.getCacheSize().catch(() => 0)
  return { bytes: files + pictures }
}

export async function clear() {
  const before = await sizes()
  for (const p of await clearable()) {
    try { fs.rmSync(p, { recursive: true, force: true }) } catch { /* still open: next time */ }
  }
  await session.defaultSession.clearCache().catch(() => {})
  const after = await sizes()
  return { freed: Math.max(0, before.bytes - after.bytes), bytes: after.bytes }
}
