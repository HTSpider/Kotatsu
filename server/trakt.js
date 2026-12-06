// Trakt (trakt.tv): the movies and episodes you finish in Kotatsu go to your Trakt history, and the movies you've
// watched on Trakt count as seen (like Letterboxd's), so Popular rows leave them out. Anime stays with AniList.
// Trakt only lets apps in with their own "API app": you make one on trakt.tv (free, a minute) and paste its Client ID
// and Client Secret here. Signing in is Trakt's device login: Kotatsu shows a short code, you type it at
// trakt.tv/activate, and Kotatsu is let in (no password goes through Kotatsu). Runs on the PC only; what you finish on
// the phone reaches the PC with your progress and goes from there.
import { settings, saveSettings, loadFile, saveFile } from './store.js'
import * as seen from './seen.js'
import { note } from './log.js'

const API = 'https://api.trakt.tv'
const phoneApp = process.env.KOTATSU_PHONE_APP === '1'
const sent = loadFile('trakt-sent.json', {}) // videoId -> when it went to Trakt
let login = null // the device login under way: { code, url, device, until, every }
let problem = ''
const t = () => settings.trakt || {}
const save = () => { try { saveSettings() } catch { /* next time */ } }

async function call(route, { method = 'GET', body, auth = true, retried = false } = {}) {
  const app = t()
  if (!app.clientId) throw new Error('Add your Trakt app first.')
  if (auth) await freshToken()
  const res = await fetch(`${API}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json', 'User-Agent': 'Kotatsu', 'trakt-api-version': '2', 'trakt-api-key': app.clientId,
      ...(auth ? { Authorization: `Bearer ${t().access}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  })
  // Too many at once: Trakt says how long to wait.
  if (res.status === 429 && !retried) {
    await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get('retry-after')) || 2, 30) * 1000))
    return call(route, { method, body, auth, retried: true })
  }
  if (res.status === 401 && auth && !retried && t().refresh) {
    await refreshToken()
    return call(route, { method, body, auth, retried: true })
  }
  return res
}

async function tokens(body) {
  const res = await call('/oauth/token', { method: 'POST', auth: false, body })
  if (!res.ok) throw new Error(`Trakt refused the sign-in (${res.status})`)
  keep(await res.json())
}
function keep(data) {
  settings.trakt = { ...t(), access: data.access_token, refresh: data.refresh_token, expires: ((data.created_at || Date.now() / 1000) + (data.expires_in || 86400)) * 1000 }
  save()
}
async function refreshToken() {
  await tokens({ refresh_token: t().refresh, client_id: t().clientId, client_secret: t().clientSecret, redirect_uri: 'urn:ietf:wg:oauth:2.0:oob', grant_type: 'refresh_token' })
}
async function freshToken() {
  if (!t().access) throw new Error('Not signed in to Trakt.')
  if (t().expires && Date.now() > t().expires - 3600000) await refreshToken()
}

export function status() {
  const app = t()
  return {
    app: Boolean(app.clientId && app.clientSecret), connected: Boolean(app.access), user: app.user || '',
    login: login && Date.now() < login.until ? { code: login.code, url: login.url } : null,
    sent: Object.keys(sent).length, seenFilms: app.films || 0, problem,
  }
}

export function setApp(clientId, clientSecret) {
  clientId = String(clientId || '').trim()
  clientSecret = String(clientSecret || '').trim()
  if (!/^[a-f0-9]{40,128}$/i.test(clientId) || !/^[a-f0-9]{40,128}$/i.test(clientSecret)) throw new Error('That doesn\'t look like a Trakt Client ID and Client Secret.')
  settings.trakt = { clientId, clientSecret }
  login = null
  save()
}

export function signOut() {
  if (t().access) call('/oauth/revoke', { method: 'POST', auth: false, body: { token: t().access, client_id: t().clientId, client_secret: t().clientSecret } }).catch(() => {})
  settings.trakt = { clientId: t().clientId, clientSecret: t().clientSecret }
  login = null
  save()
}

// Trakt's device login: a code to type at trakt.tv/activate; Kotatsu asks every few seconds whether you have.
export async function startLogin() {
  const res = await call('/oauth/device/code', { method: 'POST', auth: false, body: { client_id: t().clientId } })
  if (!res.ok) throw new Error(res.status === 403 || res.status === 401 ? 'Trakt doesn\'t know that Client ID.' : `Trakt answered ${res.status}`)
  const d = await res.json()
  login = { code: d.user_code, url: d.verification_url, device: d.device_code, until: Date.now() + d.expires_in * 1000, every: (d.interval || 5) * 1000 }
  const mine = login
  ;(async () => {
    while (login === mine && Date.now() < mine.until) {
      await new Promise((r) => setTimeout(r, mine.every))
      if (login !== mine) return
      const r = await call('/oauth/device/token', { method: 'POST', auth: false, body: { code: mine.device, client_id: t().clientId, client_secret: t().clientSecret } }).catch(() => null)
      if (!r || r.status === 400) continue // not typed in yet
      if (r.status === 429) { mine.every += 1000; continue }
      if (r.ok) {
        keep(await r.json())
        login = null
        problem = ''
        const me = await call('/users/settings').then((x) => x.json()).catch(() => null)
        settings.trakt = { ...t(), user: me?.user?.username || '' }
        save()
        note(`trakt: signed in${t().user ? ` as ${t().user}` : ''}`)
        syncSoon()
        return
      }
      login = null // denied (418), expired (410) or already used (409)
      return
    }
  })()
  return { code: login.code, url: login.url }
}

// ----- Sending what you finish -----
// Every movie and episode you've finished (Kotatsu's own record of them) that hasn't gone yet. Kept until Trakt has
// it, so nothing is lost while it can't be reached; one Trakt doesn't know is not tried again.
let finishedList = () => []
export function useFinished(list) { finishedList = list }
const isMovie = (v) => /^tt\d+$/.test(v)
const episodeOf = (v) => v.match(/^(tt\d+):(\d+):(\d+)$/)

async function sendFinished() {
  const todo = finishedList().filter((f) => (f.type === 'movie' || f.type === 'series') && f.videoId && !sent[f.videoId]
    && (isMovie(f.videoId) || episodeOf(f.videoId))).slice(0, 100)
  if (!todo.length) return 0
  const movies = []
  const shows = new Map()
  for (const f of todo) {
    const at = new Date(f.at || Date.now()).toISOString()
    if (isMovie(f.videoId)) { movies.push({ ids: { imdb: f.videoId }, watched_at: at }); continue }
    const [, imdb, s, e] = episodeOf(f.videoId)
    const show = shows.get(imdb) || { ids: { imdb }, seasons: [] }
    let season = show.seasons.find((x) => x.number === Number(s))
    if (!season) show.seasons.push(season = { number: Number(s), episodes: [] })
    season.episodes.push({ number: Number(e), watched_at: at })
    shows.set(imdb, show)
  }
  const res = await call('/sync/history', { method: 'POST', body: { movies, shows: [...shows.values()] } })
  if (!res.ok) throw new Error(`Trakt answered ${res.status}`)
  const now = Date.now()
  for (const f of todo) sent[f.videoId] = now
  saveFile('trakt-sent.json', sent)
  return todo.length
}

// Movies you've watched on Trakt count as seen, like your Letterboxd films.
async function takeWatched() {
  const res = await call('/sync/watched/movies')
  if (!res.ok) throw new Error(`Trakt answered ${res.status}`)
  const list = (await res.json()).map((w) => ({ title: w.movie?.title, year: w.movie?.year })).filter((m) => m.title)
  seen.addTitles(list, 'Trakt')
  settings.trakt = { ...t(), films: list.length }
  save()
}

let running = null
export function sync() {
  if (phoneApp || !t().access || running) return running || Promise.resolve()
  running = (async () => {
    try {
      const n = await sendFinished()
      if (n) note(`trakt: ${n} sent to your history`)
      if (Date.now() - (t().watchedAt || 0) > 6 * 3600000) {
        await takeWatched()
        settings.trakt = { ...t(), watchedAt: Date.now() }
        save()
      }
      problem = ''
    } catch (error) {
      problem = error.message
      note(`trakt: ${error.message}`)
    } finally {
      running = null
    }
  })()
  return running
}
let soon = null
export function syncSoon() { clearTimeout(soon); soon = setTimeout(sync, 15000) }
if (!phoneApp) {
  setTimeout(sync, 60000).unref?.()
  setInterval(sync, 30 * 60000).unref?.()
}
