// A heads-up when a show you're watching gets a new episode: a Windows notification and a dot on the Anime tab.
// Every 30 minutes your AniList Watching list is checked against the episode counts seen last time
// (user-data\new-episodes.json). Shows seen for the first time are only remembered, so nothing old pops up.
import { BrowserWindow, Notification } from 'electron'
import * as anilist from './anilist.js'
import { loadFile, saveFile } from './store.js'
import { note } from './log.js'

const state = loadFile('new-episodes.json', { aired: {}, items: [], seenAt: 0 })
const save = () => { try { saveFile('new-episodes.json', state) } catch { /* next time */ } }

const testing = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW) // test copies stay quiet

function tell(item) {
  if (testing || !Notification.isSupported()) return
  const popup = new Notification({ title: 'New episode', body: `${item.name}: episode ${item.episode} is out`, silent: false })
  popup.on('click', () => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('http://127.0.0.1'))
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    win.webContents.executeJavaScript(`location.hash = '#/anime/${Number(item.id)}'`).catch(() => {})
  })
  popup.show()
}

export async function check() {
  if (!anilist.account().loggedIn) return note('new episodes check: not logged in')
  const list = await anilist.myList().catch((e) => { note('new episodes check failed: ' + e.message); return null })
  if (!list) return
  let changed = false
  for (const m of list) {
    if (m.list?.status !== 'CURRENT' && m.list?.status !== 'REPEATING') continue
    const aired = Number(m.aired) || 0
    const before = state.aired[m.id]
    if (before === undefined) {
      state.aired[m.id] = aired
      changed = true
      continue
    }
    if (aired > before) {
      state.aired[m.id] = aired
      changed = true
      // Only worth saying if you've caught up to it (you're not ten episodes behind anyway).
      if ((m.list.progress || 0) >= before - 1) {
        const item = { id: m.id, name: m.name, episode: aired, poster: m.poster, at: Date.now() }
        state.items = [item, ...state.items.filter((i) => i.id !== m.id)].slice(0, 30)
        tell(item)
      }
    }
  }
  if (changed) save()
  note(`new episodes check: ${list.length} on your list, ${state.items.filter((i) => Date.now() - i.at < 60000).length} new`)
}

export function news() {
  return { items: state.items, unseen: state.items.filter((i) => i.at > state.seenAt).length }
}

export function seen() {
  state.seenAt = Date.now()
  save()
  return news()
}

// First look shortly after Kotatsu opens (the list's background refresh brings the newest counts), then every 30 minutes.
setTimeout(() => {
  check().catch(() => {})
  setTimeout(() => check().catch(() => {}), 60 * 1000)
}, 20 * 1000)
setInterval(() => check().catch(() => {}), 30 * 60 * 1000)
