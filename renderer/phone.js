// Kotatsu on a phone (the phone app, or the phone's browser): the same pages as on the PC, laid out for a small touch
// screen. Everything here only runs on a phone; the PC window never sees it.
// The phone app adds window.KotatsuPhone (keeps the screen on, turns to landscape for video, casts to a TV).
import { api, toast, esc } from './app.js'

const shell = window.KotatsuPhone || null
export const isPhone = Boolean(shell) || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 700) || !window.kotatsu || location.search.includes('phone=1')

if (isPhone) {
  document.documentElement.classList.add('phone')
  // The few things the PC window gets from Windows itself: on a phone they do the nearest thing, or nothing.
  window.kotatsu ||= {
    pickFolder: async () => null,
    showInFolder: () => toast('That file is on your PC.'),
    toggleFullscreen: () => {},
    leaveFullscreen: () => {},
    // The phone app opens AniList's login page itself; in the phone's browser, logging in is done on the PC.
    anilistLogin: (clientId) => (shell?.anilistLogin
      ? new Promise((resolve) => { window.kotatsuAnilist = (token) => { window.kotatsuAnilist = null; resolve(token) }; shell.anilistLogin(clientId) })
      : (toast('Log in to AniList in Kotatsu on your PC.'), Promise.resolve(null))),
    openExternal: (url) => window.open(url, '_blank'),
  }
  start()
}

function start() {
  // A moment later: this file runs before app.js has finished loading (app.js imports it), so app.js's helpers
  // can't be called yet.
  setTimeout(startRemote, 0)
  const root = document.getElementById('player-root')
  // Video: landscape, full screen and the screen kept on. Reading: the screen kept on.
  let mode = ''
  new MutationObserver(() => {
    const now = root.querySelector('.player') ? 'video' : root.querySelector('.reader') ? 'reading' : ''
    if (now === mode) return
    mode = now
    try { shell?.screen(now) } catch { /* an older copy of the app */ }
    if (now === 'video') addCast(root.querySelector('.player'))
    else stopCast()
  }).observe(root, { childList: true })

  // Touch has no hovering. In the player: a tap shows or hides the controls, a double tap on the left or right
  // third jumps 10 seconds, and a tap on the subtitle swaps English for Japanese (and back).
  let lastTap = { at: 0, x: 0 }
  let single = null
  root.addEventListener('click', (e) => {
    const player = e.target.closest('.player')
    if (!player || player.classList.contains('mini')) return
    const zone = e.target.closest('.hover-zone')
    if (zone) {
      e.stopPropagation()
      zone.dataset.on = zone.dataset.on === '1' ? '' : '1'
      zone.dispatchEvent(new MouseEvent(zone.dataset.on ? 'mouseenter' : 'mouseleave'))
      return
    }
    if (e.target.tagName !== 'VIDEO') return
    e.stopPropagation()
    const now = Date.now()
    const side = e.clientX < innerWidth / 3 ? 'back' : e.clientX > (innerWidth * 2) / 3 ? 'forward' : ''
    if (side && now - lastTap.at < 300 && Math.abs(e.clientX - lastTap.x) < 80) {
      clearTimeout(single)
      lastTap.at = 0
      player.querySelector(`.controls [data-p="${side}"]`)?.click()
      return
    }
    lastTap = { at: now, x: e.clientX }
    clearTimeout(single)
    single = setTimeout(() => {
      if (player.classList.contains('idle')) player.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
      else if (!player.querySelector('video').paused) player.classList.add('idle')
    }, side ? 300 : 0)
  }, true)

  // In the phone's browser: offer the app (once it's been built on the PC), until it's waved away.
  if (!shell && !localStorage.getItem('phoneAppNo')) {
    api('/api/phone').then((p) => {
      if (!p.hasApp) return
      const bar = document.createElement('div')
      bar.className = 'phone-app'
      bar.innerHTML = '<span>Kotatsu has an app for this phone</span><a class="btn small primary" href="/phone/kotatsu.apk">Get the app</a><button class="btn small" aria-label="Not now">Not now</button>'
      bar.querySelector('button').onclick = () => { localStorage.setItem('phoneAppNo', '1'); bar.remove() }
      document.body.append(bar)
    }).catch(() => {})
  }

  // The phone app: swap with the PC whenever Kotatsu comes back to the front (it also does every few minutes).
  if (shell?.standalone?.()) {
    try { api('/api/settings', { deviceCodecs: JSON.parse(shell.codecs()) }).catch(() => {}) } catch { /* an older app */ }
    // Swapped with your PC by itself: when Kotatsu opens or comes back, and when you leave it (home button, another app,
    // the screen going off), so the PC is up to date by the time you sit down at it.
    document.addEventListener('visibilitychange', async () => {
      const before = JSON.stringify(await api('/api/progress').catch(() => null))
      await api('/api/pc/sync', {}).catch(() => {})
      // Came back to Kotatsu and the other device got further: the page shows (and Resume plays) the new spot.
      if (document.visibilityState !== 'visible' || document.querySelector('#player-root .player, #player-root .reader')) return
      if (JSON.stringify(await api('/api/progress').catch(() => null)) !== before) window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    window.kotatsuToast = (text) => toast(text, 'bad')
    // Your PC has a newer build of the app itself: Android's installer opens by itself (it always asks for one tap on
    // Install for apps that don't come from the Play Store). Once per new version, so it never nags.
    const offerApp = async () => {
      const pc = await api('/api/pc').catch(() => null)
      const newer = pc?.linked && pc.update?.apk?.versionCode
      if (!newer || newer <= shell.appVersion?.()) return
      // Once each time the app starts, until it's on that version (one missed while watching comes back next time).
      try { if (Number(sessionStorage.getItem('appOffered')) >= newer) return; sessionStorage.setItem('appOffered', String(newer)) } catch { /* no storage */ }
      toast('Getting the new version of the app from your PC…')
      shell.installUpdate(`http://${pc.address}`)
    }
    setTimeout(offerApp, 8000)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(offerApp, 5000) })
    return
  }

  // Kotatsu on the PC was closed, or the phone left the Wi-Fi: say so once, with a way back to the app's first screen
  // (which finds the PC again).
  let told = 0
  window.addEventListener('unhandledrejection', (e) => {
    if (!/failed to fetch|networkerror|load failed/i.test(String(e.reason?.message || e.reason)) || Date.now() - told < 15000) return
    told = Date.now()
    offline()
  })
}

function offline() {
  if (document.querySelector('.phone-offline')) return
  const bar = document.createElement('div')
  bar.className = 'phone-offline'
  bar.innerHTML = '<span>Can\'t reach Kotatsu on your PC</span><button class="btn small">Try again</button>'
  bar.querySelector('button').onclick = async () => {
    const ok = await fetch('/api/settings', { signal: AbortSignal.timeout(4000) }).then((r) => r.ok).catch(() => false)
    if (ok) { bar.remove(); location.reload() } else if (shell) shell.home() // the app's first screen looks for the PC
    else toast('Still no answer. Is Kotatsu open on your PC?', 'bad')
  }
  document.body.append(bar)
}

// ----- Casting to a TV (phone app only) -----
// The TV plays the video straight from Kotatsu on your PC; the phone is the remote. The video on the phone waits,
// and carries on from where the TV got to when casting stops.
const CAST_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4"/><circle cx="3.6" cy="19.4" r="1.1" fill="currentColor"/></svg>'
const cast = { on: false, device: '', from: 0, at: 0, paused: false, key: '', panel: null, loading: false }
const clock = (t) => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const s = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}` }

function addCast(player) {
  if (!shell?.castPick || !player || player.querySelector('[data-cast]')) return
  const button = document.createElement('button')
  button.className = 'pbtn'
  button.dataset.cast = '1'
  button.setAttribute('aria-label', 'Cast to a TV')
  button.innerHTML = CAST_ICON
  button.onclick = (e) => { e.stopPropagation(); shell.castPick() }
  player.querySelector('.top').append(Object.assign(document.createElement('div'), { className: 'grow', style: 'flex:1' }), button)
  // Already casting (the next episode opened): carry on on the TV.
  if (cast.on) waitThenLoad()
}

// The player has to know the video before the TV can be sent it.
function waitThenLoad(tries = 0) {
  const p = window.kotatsuPlayer
  if (!cast.on || !p) return
  if (!p.state?.probe) { if (tries < 300) setTimeout(() => waitThenLoad(tries + 1), 500); return }
  load(p.position())
}

async function load(from) {
  const p = window.kotatsuPlayer
  if (!p || cast.loading) return
  cast.loading = true
  try {
    p.video.pause()
    const { key } = await api('/api/phone/cast-key')
    const base = `${location.origin}`
    const subs = p.state.cues?.en?.length ? 'en' : p.state.cues?.ja?.length ? 'ja' : ''
    cast.from = Math.max(0, from)
    cast.at = cast.from
    cast.key = p.key
    shell.castLoad(JSON.stringify({
      url: `${base}/media/${p.key}?t=${cast.from.toFixed(2)}&audio=${p.state.audio || 0}&k=${key}`,
      title: p.info?.name || 'Kotatsu',
      sub: p.info?.episode ? `Episode ${p.info.episode}${p.info.episodeName ? ` - ${p.info.episodeName}` : ''}` : '',
      poster: /^https:/.test(p.info?.poster || '') ? p.info.poster : '',
      // The lines start again from zero with the video, so they're moved back by where it started.
      subs: subs && p.state.mode !== 'off' ? `${base}/cast-subs/${p.key}.vtt?lang=${subs}&from=${cast.from.toFixed(2)}&k=${key}` : '',
      lang: subs || 'en',
    }))
    showPanel()
  } catch (error) {
    toast(`Couldn't cast: ${error.message}`, 'bad')
  } finally {
    cast.loading = false
  }
}

function showPanel() {
  const player = document.querySelector('#player-root .player')
  if (!player) return
  cast.panel?.remove()
  const panel = document.createElement('div')
  panel.className = 'cast-panel'
  panel.innerHTML = `<div class="cast-on">${CAST_ICON}<span>Playing on <b></b></span></div>
    <div class="cast-time">0:00</div>
    <div class="cast-buttons"><button class="pbtn" data-c="back" aria-label="Back 10 seconds">−10</button>
    <button class="pbtn big" data-c="toggle" aria-label="Play or pause">Pause</button>
    <button class="pbtn" data-c="forward" aria-label="Forward 10 seconds">+10</button></div>
    <button class="btn small" data-c="stop">Stop casting</button>`
  panel.querySelector('b').textContent = cast.device || 'your TV'
  panel.addEventListener('click', (e) => {
    e.stopPropagation()
    const c = e.target.closest('[data-c]')?.dataset.c
    if (c === 'toggle') shell.castCommand(cast.paused ? 'play' : 'pause')
    else if (c === 'back') load(cast.at - 10)
    else if (c === 'forward') load(cast.at + 10)
    else if (c === 'stop') shell.castCommand('stop')
  })
  player.append(panel)
  player.classList.add('casting')
  cast.panel = panel
}

function stopCast() {
  // The player closed: the TV stops too.
  if (cast.on && !document.querySelector('#player-root .player')) try { shell.castCommand('stop') } catch { /* gone already */ }
}

// The phone app calls this with what the TV is doing.
window.kotatsuCast = (event) => {
  if (event.state === 'connected') {
    cast.on = true
    cast.device = event.device || ''
    waitThenLoad()
  } else if (event.state === 'time') {
    cast.at = cast.from + (Number(event.position) || 0)
    if (cast.panel) cast.panel.querySelector('.cast-time').textContent = clock(cast.at)
  } else if (event.state === 'playing' || event.state === 'paused') {
    cast.paused = event.state === 'paused'
    if (cast.panel) cast.panel.querySelector('[data-c="toggle"]').textContent = cast.paused ? 'Play' : 'Pause'
  } else if (event.state === 'ended') {
    cast.on = false
    cast.panel?.remove()
    cast.panel = null
    const player = document.querySelector('#player-root .player')
    player?.classList.remove('casting')
    // Carry on here from where the TV got to (which also saves the place).
    const p = window.kotatsuPlayer
    if (p && player && cast.key === p.key) { p.seek(cast.at); p.video.play().catch(() => {}) }
  } else if (event.state === 'problem') {
    toast(event.message || "Couldn't cast to that TV.", 'bad')
  }
}

// ----- The phone app's own video player -----
// In the phone app Kotatsu runs on the phone itself, and videos play in Android's own player (any format, hardware
// decoding). This hands the video over, then follows what it says: where you got to (progress and AniList), Next
// episode, another source, Save line.
export const standalone = Boolean(shell?.standalone?.())
const sessions = new Map()

export function nativePlay({ key, url, pcKey = null, retry = null, info, stream, resumeAt, next, otherSource, onClose }) {
  const session = Math.random().toString(36).slice(2)
  const englishAudio = info.type === 'anime' ? Boolean(info.dub)
    : /united states|united kingdom|usa|uk|canada|australia|new zealand|ireland/i.test(info.country || '')
  // The language the player starts on: English when chosen, else the title's own (Korean for a Korean show), else Japanese.
  const own = { korea: 'ko', china: 'zh', taiwan: 'zh', 'hong kong': 'zh', france: 'fr', spain: 'es', mexico: 'es', germany: 'de', italy: 'it',
    brazil: 'pt', india: 'hi', russia: 'ru', turkey: 'tr', poland: 'pl', denmark: 'da', sweden: 'sv', norway: 'no', thailand: 'th', netherlands: 'nl' }
  const ownLanguage = Object.entries(own).find(([c]) => new RegExp(c, 'i').test(info.country || ''))?.[1]
  const audioLanguage = englishAudio ? 'en' : info.type === 'anime' || /japan/i.test(info.country || '') ? 'ja' : ownLanguage || 'en'
  const sub = info.episode ? `${info.season ? `S${info.season} · ` : ''}Episode ${info.episode}${info.episodeName ? ` - ${info.episodeName}` : ''}` : ''
  const s = { key, pcKey, info, stream, next, otherSource, onClose, done: false, last: 0, started: false }
  sessions.set(session, s)
  // Next to nothing arrived in 25 s and it hasn't started (nobody connected, or one person sending nothing): the next
  // source is tried by itself, like on the PC.
  if (retry && key) {
    const opened = Date.now()
    const watch = setInterval(async () => {
      if (s.done || s.started) return clearInterval(watch)
      if (Date.now() - opened < 25000) return
      const job = (await api('/api/jobs').catch(() => [])).find((j) => j.key === key)
      if (!job || job.done || (job.downloaded || 0) >= 2e6 || (job.speed || 0) >= 100e3 || s.done || s.started) return
      clearInterval(watch)
      try { shell.playerToast('This source isn’t sending anything. Trying another one…') } catch { /* an older app */ }
      retry()
    }, 2000)
  }
  shell.play(JSON.stringify({
    session, url: url || `${location.origin}/raw/${key}`, title: info.name || '', sub, start: resumeAt || 0, englishAudio, audioLanguage,
    hasNext: Boolean(next), nextLabel: next ? `${next.label}${next.filler ? ' · Filler' : ''}` : '', canChooseSource: Boolean(otherSource), canSave: !info.private,
    canSendToPc: Boolean(remote.state.reachable && info.id && !info.private), // Watch on PC
    videoId: info.videoId || '', // Timing is remembered per video, like on the PC
  }))
  // Skip times and Japanese lines follow when they arrive, so the video never waits for them.
  const extras = (data) => { try { shell.playerExtras(JSON.stringify({ session, ...data })) } catch { /* an older app */ } }
  const skipUrl = info.mal && info.episode ? `/api/skips?mal=${info.mal}&ep=${info.episode}`
    : /^tt\d+:\d+:\d+$/.test(info.videoId || '') ? `/api/skips?video=${encodeURIComponent(info.videoId)}` : null
  if (skipUrl) api(skipUrl).then((skips) => skips?.length && extras({ skips })).catch(() => {})
  if ((key || pcKey) && info.type === 'anime' && !englishAudio && !info.private) {
    api(key ? `/api/jimaku/${key}` : `/api/pc/jimaku/${pcKey}`).then((r) => r?.cues?.length && extras({ japanese: r.cues })).catch(() => {})
  }
  // English for every movie and show: the player uses these lines only when the video has no English track of its own.
  if ((key || pcKey) && (info.type === 'movie' || info.type === 'series') && !info.private) {
    api(key ? `/api/opensubs/${key}?lang=eng` : `/api/pc/opensubs/${pcKey}?lang=eng`).then((r) => r?.cues?.length && extras({ english: r.cues })).catch(() => {})
  }
  return { close: () => finish(session) }
}

// One save at a time per video, and closing waits for the one under way (a finished episode's save takes a few
// seconds; Home redrawn before it landed showed the old episode).
function saveProgress(s, position, duration) {
  const now = () => saveNow(s, position, duration)
  s.saving = (s.saving || Promise.resolve()).then(now, now)
  return s.saving
}

async function saveNow(s, position, duration) {
  if (!s.info.id || !duration || position < 5 || s.info.private) return
  if (Math.abs(position - s.last) < 1) return // paused: the same spot again would count as newer than the PC's
  s.last = position
  const reply = await api('/api/progress', { ...s.info, position, duration, stream: s.stream }).catch(() => null)
  if (reply?.synced?.status) toast(reply.synced.finished ? `AniList updated: episode ${reply.synced.progress} watched${reply.synced.status === 'COMPLETED' ? ' · Completed' : ''}` : `AniList updated: ${reply.synced.status === 'REPEATING' ? 'Rewatching' : 'Watching'}`, 'good')
  else if (reply?.synced?.error) toast(`Couldn't update AniList: ${reply.synced.error}`, 'bad')
}

async function finish(session, position, duration) {
  const s = sessions.get(session)
  if (!s || s.done) return s
  s.done = true
  sessions.delete(session)
  if (position !== undefined) await saveProgress(s, position, duration)
  else await s.saving
  api('/api/pc/sync-soon', {}).catch(() => {}) // closing a video: your PC hears where you got to
  const closed = s.key ? await api(`/api/jobs/${s.key}/close`, {}).catch(() => null) : null
  if (closed?.recycled) toast(`Deleted ${closed.recycled}`, 'good')
  s.onClose?.()
  return s
}

window.kotatsuNative = async (e) => {
  const s = sessions.get(e.session)
  if (!s) return
  if (e.type === 'time') { s.started = true; saveProgress(s, e.position, e.duration) }
  else if (e.type === 'closed') finish(e.session, e.position, e.duration)
  else if (e.type === 'to-pc') {
    // Watch on PC: this phone's spot is saved, then your PC opens the same episode there.
    await finish(e.session, e.position, e.duration)
    const reply = await api('/api/pc/continue', { info: s.info, position: e.position, duration: e.duration }).catch((error) => ({ error: error.message }))
    toast(reply.error || 'Carrying on on your PC', reply.error ? 'bad' : 'good')
  }
  else if (e.type === 'next') { await finish(e.session, e.position, e.duration); s.next?.play() }
  else if (e.type === 'problem') api('/api/phone/problem', { key: s.key, why: e.why, file: s.info.private ? '' : s.stream?.filename || s.stream?.release || s.info.name }).catch(() => {})
  else if (e.type === 'other-source') { await finish(e.session, e.position, e.duration); s.otherSource?.() }
  else if (e.type === 'save') {
    const reply = await api(s.key ? '/api/save-line' : '/api/pc/save-line', { key: s.key, pcKey: s.pcKey, currentTime: e.position, paused: false, shift: 0, cues: e.cues }).catch((error) => ({ error: error.message }))
    const said = reply.error || `Saved: ${reply.sentence}${reply.toPc ? " · goes to your PC's Anki Card Miner" : reply.waiting ? ' · added when Anki Card Miner opens' : ''}`
    toast(said, reply.error ? 'bad' : 'good')
    try { shell.playerToast(said) } catch { /* an older app */ }
  }
}

// ----- Your PC: the phone as a remote for Kotatsu on the PC (server/remote.js) -----
// When the PC can be reached (linked, same Wi-Fi, Kotatsu open there), a "Your PC" bar sits above the tab bar. It opens
// the remote: what the PC is playing, pause, jump, seek, volume, skip, next episode, full screen and stop. "Play on PC"
// sends Play (on a title, an episode, a Continue watching card) to the PC instead of playing it here.
const SENDS = new Set(['play', 'anime-play', 'anime-next', 'resume'])
const remote = {
  state: { reachable: false, playing: null }, at: 0, open: false, seeking: false, timer: null,
  target: (() => { try { return localStorage.getItem('playOn') || 'phone' } catch { return 'phone' } })(),
}

function startRemote() {
  const bar = document.createElement('button')
  bar.className = 'pc-bar'
  bar.hidden = true
  bar.addEventListener('click', () => openRemote(true))
  const sheet = document.createElement('div')
  sheet.className = 'pc-remote'
  sheet.hidden = true
  sheet.innerHTML = `<div class="pc-sheet" role="dialog" aria-label="Your PC">
    <div class="pc-head"><b>Your PC</b><button class="pbtn" data-r="close" aria-label="Close">✕</button></div>
    <div class="pc-target"><span>Play on</span><div class="seg"><button data-r="target" data-to="phone">This phone</button><button data-r="target" data-to="pc">PC</button></div></div>
    <div class="pc-now"></div>
    <div class="pc-power"><button class="btn small pc-sleep" data-r="sleep" hidden></button><button class="btn small" data-r="power" data-to="quit">Close Kotatsu on PC</button><button class="btn small" data-r="power" data-to="shutdown">Turn off PC</button></div></div>`
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet) return openRemote(false)
    const b = e.target.closest('[data-r]')
    if (!b) return
    const r = b.dataset.r
    if (r === 'close') openRemote(false)
    else if (r === 'handoff') handoff(b)
    else if (r === 'power') power(b.dataset.to)
    else if (r === 'sleep') send({ action: 'sleep', value: remote.state.playing?.sleep ? 0 : 1 }).then((ok) => ok && toast(remote.state.playing?.sleep ? 'Your PC stays on' : 'Your PC turns off after this episode', 'good'))
    else if (r === 'target') {
      remote.target = b.dataset.to
      try { localStorage.setItem('playOn', remote.target) } catch { /* just for now */ }
      draw()
    } else send({ action: r, value: b.dataset.value, mode: b.dataset.mode })
  })
  sheet.addEventListener('change', (e) => {
    if (e.target.name === 'seek') { remote.seeking = false; send({ action: 'seek', value: Number(e.target.value) }) }
    if (e.target.name === 'volume') send({ action: 'volume', value: Number(e.target.value) / 100 })
  })
  sheet.addEventListener('input', (e) => {
    if (e.target.name !== 'seek') return
    remote.seeking = true
    sheet.querySelector('.pc-at').textContent = clock(Number(e.target.value))
  })
  document.querySelector('.rail').after(bar) // above the tab bar, in the layout (see .pc-bar)
  document.body.append(sheet)
  remote.bar = bar
  remote.sheet = sheet

  // Play on PC: Play on the phone's pages goes to the PC (the same page, the same button there).
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]')
    if (!el || remote.target !== 'pc' || !SENDS.has(el.dataset.action) || el.closest('.pc-remote')) return
    if (el.dataset.action === 'resume' && /^mg/.test(el.dataset.id || '')) return // reading stays on the phone
    if (!remote.state.reachable) { toast('Your PC isn’t answering, so it plays here.'); return }
    e.preventDefault()
    e.stopPropagation()
    send({ action: 'open', hash: location.hash || '#/home', press: { ...el.dataset } }).then((ok) => {
      if (!ok) return
      toast('Playing on your PC', 'good')
      openRemote(true)
    })
  }, true)

  poll()
  setInterval(drawTime, 500)
}

async function send(body) {
  try {
    await api('/api/pc/remote', body)
    setTimeout(poll, 300)
    return true
  } catch (error) {
    toast(error.message, 'bad')
    return false
  }
}

// Close Kotatsu on the PC (its main display goes back first), or that and then turn the PC off.
async function power(what) {
  if (!confirm(what === 'shutdown' ? 'Close Kotatsu and turn off your PC?' : 'Close Kotatsu on your PC?')) return
  try {
    await api('/api/pc/power', { what })
    toast(what === 'shutdown' ? 'Your PC is turning off' : 'Kotatsu on your PC is closing', 'good')
    openRemote(false)
  } catch (error) {
    toast(error.message, 'bad')
  }
}

// Continue on this phone: the PC pauses and this phone plays the same episode from the same second.
async function handoff(button) {
  button.disabled = true
  try {
    // The PC pauses and its exact spot becomes this phone's; Resume then plays it (from your PC's copy over Wi-Fi when
    // it has one, so Next episode and Save line work as usual).
    const { id } = await api('/api/pc/handoff', {})
    openRemote(false)
    // Resume, pressed here (a button inside the remote, so "Play on PC" doesn't send it back to the PC).
    const resume = document.createElement('button')
    resume.hidden = true
    resume.dataset.action = 'resume'
    resume.dataset.id = id
    remote.sheet.append(resume)
    resume.click()
    setTimeout(() => resume.remove(), 1000)
  } catch (error) {
    toast(error.message, 'bad')
  } finally {
    button.disabled = false
  }
}

async function poll() {
  clearTimeout(remote.timer)
  remote.state = await api('/api/pc/remote/state').catch(() => ({ reachable: false }))
  remote.at = Date.now()
  draw()
  remote.timer = setTimeout(poll, remote.open ? 1000 : 4000)
}

function openRemote(on) {
  remote.open = on
  remote.sheet.hidden = !on
  if (on) poll()
}

// Where the PC is now: its last report, moved on by the time since (while playing).
const position = (p) => Math.min(p.position + (p.paused ? 0 : (Date.now() - remote.at) / 1000), p.duration || Infinity)

function draw() {
  const { reachable, playing: p } = remote.state
  const busy = document.querySelector('#player-root .player, #player-root .reader')
  remote.bar.hidden = !reachable || Boolean(busy)
  document.body.classList.toggle('pc-bar-on', !remote.bar.hidden)
  remote.bar.classList.toggle('on', remote.target === 'pc')
  remote.bar.innerHTML = p
    ? `<span class="dot"></span><span class="what">On your PC: <b>${esc(p.name)}</b></span><span>${p.paused ? 'Paused' : 'Playing'}</span>`
    : `<span class="dot"></span><span class="what">Your PC</span><span>${remote.target === 'pc' ? 'Play on PC' : ''}</span>`
  if (!reachable && remote.open) openRemote(false)
  for (const b of remote.sheet.querySelectorAll('[data-r="target"]')) b.classList.toggle('on', b.dataset.to === remote.target)
  const sleep = remote.sheet.querySelector('.pc-sleep')
  sleep.hidden = !p
  sleep.classList.toggle('primary', Boolean(p?.sleep))
  sleep.textContent = p?.sleep ? 'Turns off after this episode · Keep on' : 'Turn off after this episode'
  const now = remote.sheet.querySelector('.pc-now')
  if (!p) {
    now.dataset.name = ''
    now.innerHTML = '<p class="pc-idle">Nothing playing on your PC.</p>'
    return
  }
  // Drawn once per title; after that only what changed, so a slider being dragged isn't pulled away.
  if (now.dataset.name !== p.name + p.sub) {
    now.dataset.name = p.name + p.sub
    now.innerHTML = `<div class="pc-title"><b>${esc(p.name)}</b><span>${esc(p.sub || '')}</span></div>
      <input type="range" name="seek" min="0" max="${p.duration || 1}" step="1" value="${Math.round(position(p))}" aria-label="Position">
      <div class="pc-times"><span class="pc-at">${clock(position(p))}</span><span>${clock(p.duration)}</span></div>
      <div class="pc-buttons"><button class="pbtn" data-r="jump" data-value="-10" aria-label="Back 10 seconds">−10</button>
        <button class="pbtn big" data-r="toggle" aria-label="Play or pause"></button>
        <button class="pbtn" data-r="jump" data-value="30" aria-label="Forward 30 seconds">+30</button></div>
      <div class="pc-extra"><button class="btn small" data-r="skip" hidden></button><button class="btn small" data-r="next" hidden></button></div>
      <button class="btn primary pc-handoff" data-r="handoff" hidden>Continue on this phone</button>
      <div class="pc-volume"><button class="pbtn" data-r="mute" aria-label="Mute"></button><input type="range" name="volume" min="0" max="100" step="1" aria-label="Volume"></div>
      <div class="pc-extra"><button class="btn small" data-r="fullscreen">Full screen</button><button class="btn small" data-r="stop">Stop</button></div>
      <div class="pc-subs"></div>`
  }
  now.querySelector('[data-r="toggle"]').textContent = p.paused ? '▶' : '❚❚'
  now.querySelector('[data-r="mute"]').textContent = p.muted ? '🔇' : '🔊'
  const skip = now.querySelector('[data-r="skip"]')
  skip.hidden = !p.skip
  skip.textContent = p.skip
  const next = now.querySelector('[data-r="next"]')
  next.hidden = !p.next
  next.textContent = p.next ? `Next: ${p.next}` : ''
  now.querySelector('[data-r="handoff"]').hidden = p.info === null
  drawSubs(now.querySelector('.pc-subs'), p.subs)
  const seek = now.querySelector('[name="seek"]')
  if (!remote.seeking) seek.max = p.duration || 1
  const vol = now.querySelector('[name="volume"]')
  if (document.activeElement !== vol) vol.value = Math.round((p.muted ? 0 : p.volume) * 100)
  drawTime()
}

// The PC's subtitles: the same choices as the player's Subtitles menu there, and its Timing.
function drawSubs(box, subs) {
  const mark = JSON.stringify(subs || null)
  if (box.dataset.mark === mark) return
  box.dataset.mark = mark
  if (!subs) { box.innerHTML = ''; return }
  const shown = subs.shift === 0 ? 'On time' : `${subs.shift > 0 ? 'Later' : 'Earlier'} by ${Math.abs(subs.shift).toFixed(1)} s`
  box.innerHTML = `<h4>Subtitles</h4>${subs.choices.map((c) => `<button class="pc-choice ${c.mode === subs.mode ? 'on' : ''}" data-r="subs" data-mode="${c.mode}" ${c.disabled ? 'disabled' : ''}>
      <i aria-hidden="true">${c.mode === subs.mode ? '✓' : ''}</i><span><b>${esc(c.label)}</b>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span></button>`).join('')}
    <h4>Timing</h4><div class="pc-timing"><button class="pbtn" data-r="subshift" data-value="-0.5" aria-label="Subtitles 0.5 seconds earlier">−</button><span>${shown}</span>
      <button class="pbtn" data-r="subshift" data-value="0.5" aria-label="Subtitles 0.5 seconds later">+</button>${subs.shift ? '<button class="btn small" data-r="subshift" data-mode="reset">Reset</button>' : ''}</div>`
}

function drawTime() {
  const p = remote.state.playing
  if (!p || !remote.open || remote.seeking) return
  const seek = remote.sheet.querySelector('[name="seek"]')
  const at = remote.sheet.querySelector('.pc-at')
  if (seek) seek.value = Math.round(position(p))
  if (at) at.textContent = clock(position(p))
}
