// The built-in player. The server sends the video from any spot; seeking far asks for a new start.
// Subtitles are drawn by Kotatsu itself: English normally, and Japanese while the pointer is over them
// (the same hover as Anki Card Miner's Seanime plugin). The subtitle menu can also show Japanese only, both, or none.
import { api, esc, toast, clock } from './app.js'
import { icons } from './icons.js'

const LANGUAGES = {
  jpn: 'Japanese', ja: 'Japanese', eng: 'English', en: 'English', rus: 'Russian', ukr: 'Ukrainian', spa: 'Spanish', fre: 'French',
  fra: 'French', ger: 'German', deu: 'German', ita: 'Italian', por: 'Portuguese', kor: 'Korean', chi: 'Chinese', zho: 'Chinese',
  hin: 'Hindi', ara: 'Arabic', pol: 'Polish', tur: 'Turkish', dut: 'Dutch', nld: 'Dutch', swe: 'Swedish', und: 'Unknown',
}
const SUB_MODES = [
  ['hover', 'English, Japanese on hover'],
  ['ja', 'Japanese'],
  ['both', 'Japanese and English'],
  ['off', 'Off'],
]

const isJapanese = (t) => /^(jpn|ja|jp)$/.test(t.language) || /japan|日本語/i.test(t.title)
const isEnglish = (t) => /^(eng|en)$/.test(t.language) || /english/i.test(t.title)
const plain = (t) => !t.forced && !/sign|song|forced|sdh|\bcc\b/i.test(t.title)

// A track with no language label (fan releases and Amazon rips often leave it off) is taken as English when nothing
// is labelled English; if its lines turn out to be Japanese, fetchSubs moves it over.
const unlabelled = (t) => !t.language || t.language === 'und'
function pickTracks(subs) {
  const ja = subs.filter(isJapanese).sort((a, b) => plain(b) - plain(a))[0]
  const en = subs.filter(isEnglish).sort((a, b) => plain(b) - plain(a))[0]
    || subs.filter((t) => unlabelled(t) && !isJapanese(t) && t.n !== ja?.n).sort((a, b) => plain(b) - plain(a))[0]
  return { ja: ja ? ja.n : null, en: en ? en.n : null, guessedEn: Boolean(en && !isEnglish(en)) }
}
const looksJapanese = (cues) => cues.length >= 5 && cues.filter((c) => /[぀-ヿ一-鿿]/.test(c.text)).length > cues.length * 0.5

// The original language by default: a track called "Original", else Japanese for Japanese titles, else the file's default.
function pickAudio(audio, info) {
  if (!audio.length) return 0
  const at = (test) => audio.findIndex(test)
  let n = info.dub ? at(isEnglish) : -1
  if (n < 0) n = at((t) => /original/i.test(t.title))
  if (n < 0 && (info.kind === 'anime' || /japan/i.test(info.country || ''))) n = at(isJapanese)
  if (n < 0 && /united states|united kingdom|usa|uk|canada|australia/i.test(info.country || '')) n = at(isEnglish)
  if (n < 0) n = at((t) => t.default)
  return Math.max(n, 0)
}

function trackName(t) {
  const language = LANGUAGES[t.language] || (t.language ? t.language.toUpperCase() : 'Track')
  return t.title && !t.title.toLowerCase().includes(language.toLowerCase()) ? `${language} · ${t.title}` : language
}

const SKIP_LABEL = { op: 'Skip opening', 'mixed-op': 'Skip opening', ed: 'Skip ending', 'mixed-ed': 'Skip ending', recap: 'Skip recap', preview: 'Skip preview' }
const PART_NAME = { op: 'Opening', 'mixed-op': 'Opening', ed: 'Ending', 'mixed-ed': 'Ending', recap: 'Recap', preview: 'Preview' }

// How far to move one set of lines so they start when the other's do (most lines of a scene start together in both
// languages): the most common difference between nearby starts, to a tenth of a second. 0 when there's no clear answer.
function alignOffset(move, to) {
  const votes = new Map()
  const starts = to.map((c) => c.start)
  for (const c of move.slice(0, 400)) {
    for (const t of starts) {
      const d = t - c.start
      if (d < -60) continue
      if (d > 60) break
      const bin = Math.round(d * 10)
      votes.set(bin, (votes.get(bin) || 0) + 1)
    }
  }
  let best = 0
  let most = 0
  for (const [bin, n] of votes) {
    const near = n + (votes.get(bin - 1) || 0) + (votes.get(bin + 1) || 0)
    if (near > most) { most = near; best = bin }
  }
  const enough = most >= Math.max(10, Math.min(move.length, to.length, 400) * 0.25)
  return enough && Math.abs(best) >= 3 ? best / 10 : 0
}

function cueAt(cues, time) {
  let lo = 0
  let hi = cues.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].end < time) lo = mid + 1
    else if (cues[mid].start > time) hi = mid - 1
    else {
      // Lines can overlap; show every line on screen now.
      let first = mid
      while (first > 0 && cues[first - 1].end >= time && cues[first - 1].start <= time) first--
      const lines = []
      for (let i = first; i < cues.length && cues[i].start <= time; i++) if (cues[i].end >= time) lines.push(cues[i].text)
      return lines.join('\n')
    }
  }
  return ''
}

let open = null

export async function openPlayer({ key, info, stream, resumeAt, next = null, otherSource = null, onClose }) {
  if (open) await open.close()
  const root = document.getElementById('player-root')
  const subtitle = info.episode
    ? `${info.season ? `Season ${info.season} · ` : ''}Episode ${info.episode}${info.episodeName ? ` - ${info.episodeName}` : ''}`
    : ''
  root.innerHTML = `<div class="player" tabindex="-1">
    <video playsinline></video>
    <div class="loading-screen" ${info.background ? `style="--art:url('${esc(info.background).replace(/'/g, '%27')}')"` : ''}>
      <button class="pbtn loading-back" data-p="close" aria-label="Back">${icons.back}</button>
      <button class="pbtn loading-mini" data-p="mini" aria-label="Mini player" title="Mini player">${icons.mini}</button>
      <div class="loading-inner">
        ${info.logo ? `<img class="loading-logo" src="${esc(info.logo)}" alt="${esc(info.name || '')}" onerror="this.replaceWith(Object.assign(document.createElement('h1'),{className:'loading-title',textContent:this.alt}))">`
          : `<h1 class="loading-title">${esc(info.name || '')}</h1>`}
        ${subtitle ? `<span class="loading-sub">${esc(subtitle)}</span>` : ''}
        <div class="loading-bar"><i></i></div>
        <span class="loading-problem"></span>
        ${otherSource ? '<button class="btn small loading-other" data-p="other-source" hidden>Choose another source</button>' : ''}
      </div>
    </div>
    <div class="status" hidden><div class="spinner"></div></div>
    ${otherSource ? '<div class="stall-note" hidden><span>This source keeps stopping to load.</span><button class="btn small" data-p="other-source">Choose another source</button><button class="pbtn" data-p="stall-ok" aria-label="Keep this source" title="Keep this source">' + icons.close + '</button></div>' : ''}
    <div class="subs" aria-live="off"></div>
    <div class="hover-zone" hidden></div>
    <div class="top">
      <button class="pbtn" data-p="close" aria-label="Back">${icons.back}</button>
      <div class="names"><b>${esc(info.name || '')}</b>${subtitle ? `<span>${esc(subtitle)}</span>` : ''}</div>
    </div>
    <div class="mini-bar">
      <button class="pbtn" data-p="toggle" aria-label="Play or pause">${icons.pause}</button>
      <div class="grow"></div>
      <button class="pbtn" data-p="expand" aria-label="Back to the full player" title="Back to the full player">${icons.expand}</button>
      <button class="pbtn" data-p="close" aria-label="Stop watching" title="Stop watching">${icons.close}</button>
    </div>
    <div class="bottom">
      <div class="seek" role="slider" aria-label="Seek" tabindex="0"><div class="track"></div><div class="marks"></div><div class="done"></div><div class="knob"></div><span class="hover-time" hidden></span></div>
      <div class="controls">
        <button class="pbtn" data-p="toggle" aria-label="Play or pause">${icons.pause}</button>
        <button class="pbtn" data-p="back" aria-label="Back 10 seconds">${icons.back10}</button>
        <button class="pbtn" data-p="forward" aria-label="Forward 10 seconds">${icons.forward10}</button>
        <span class="time">0:00 / 0:00</span>
        <div class="grow"></div>
        <button class="pbtn" data-p="save" aria-label="Save line to Anki Card Miner" title="Save line to Anki Card Miner">${icons.save}Save line</button>
        <button class="pbtn" data-p="mute" aria-label="Mute">${icons.volume}</button>
        <input class="volume" type="range" min="0" max="1" step="0.01" aria-label="Volume">
        <button class="pbtn" data-p="audio" aria-label="Audio track">${icons.audio}</button>
        <button class="pbtn" data-p="subs" aria-label="Subtitles">${icons.subtitles}</button>
        <button class="pbtn" data-p="mini" aria-label="Mini player" title="Mini player">${icons.mini}</button>
        <button class="pbtn" data-p="fullscreen" aria-label="Full screen">${icons.fullscreen}</button>
      </div>
    </div>
    <div class="menu" hidden></div>
    <button class="skip-btn" data-p="skip" hidden></button>
    <div class="next-card" hidden>
      <span class="next-over">Next episode</span><b class="next-name">${esc(next?.label || '')}</b>
      <div class="next-buttons"><button class="btn small primary" data-p="next">${icons.play}Play now</button>
      <button class="btn small" data-p="stay">Cancel</button></div>
    </div>
  </div>`
  const el = root.querySelector('.player')
  const video = el.querySelector('video')
  const $ = (s) => el.querySelector(s)
  el.focus()

  const can = {
    hevc: MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"'),
    av1: MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'),
  }
  const state = {
    probe: null, offset: 0, wanted: 0, audio: 0, mode: localStorage.getItem('subMode') || 'hover',
    tracks: { ja: null, en: null }, cues: { ja: [], en: [] }, complete: { ja: false, en: false },
    hovering: false, closed: false, idleTimer: null, dragging: false, opened: performance.now(),
    // Subtitle timing, for subtitles made for a slightly different release (remembered for this video).
    shift: Number(localStorage.getItem(`subShift:${info.videoId || key}`)) || 0,
  }
  const position = () => video.currentTime || 0

  // Volume, remembered between videos.
  const volume = $('.volume')
  const savedVolume = Number(localStorage.getItem('volume'))
  video.volume = Number.isFinite(savedVolume) && localStorage.getItem('volume') !== null ? savedVolume : 1
  video.muted = localStorage.getItem('muted') === '1'
  const drawVolume = () => {
    volume.value = video.muted ? 0 : video.volume
    volume.style.setProperty('--level', `${(video.muted ? 0 : video.volume) * 100}%`)
    $('[data-p="mute"]').innerHTML = video.muted || video.volume === 0 ? icons.muted : icons.volume
  }
  const setVolume = (v) => {
    video.volume = Math.min(Math.max(v, 0), 1)
    video.muted = false
    localStorage.setItem('volume', String(video.volume))
    localStorage.setItem('muted', '0')
    drawVolume()
  }
  const toggleMute = () => {
    video.muted = !video.muted
    localStorage.setItem('muted', video.muted ? '1' : '0')
    drawVolume()
  }
  volume.addEventListener('input', () => setVolume(Number(volume.value)))
  drawVolume()
  const timers = []
  // Set up before anything waits, so Back works while the video is still loading.
  let feed = 0
  let controller = null
  // Back and Escape work even while the video is still being found.
  open = { close, state, video }
  el.querySelectorAll('[data-p="close"]').forEach((b) => b.addEventListener('click', close))
  // Mini player works while it's still loading too (the rest of the buttons wait until the video is ready).
  el.querySelectorAll('[data-p="mini"]').forEach((b) => b.addEventListener('click', () => setMini(true)))
  el.querySelectorAll('[data-p="expand"]').forEach((b) => b.addEventListener('click', () => setMini(false)))
  // Choose another source works at every stage too, including when the video couldn't be opened at all.
  el.querySelectorAll('[data-p="other-source"]').forEach((b) => b.addEventListener('click', () => close().then(() => otherSource?.())))
  const earlyEscape = (e) => { if (e.key === 'Escape' && !el.classList.contains('mini')) close() }
  document.addEventListener('keydown', earlyEscape)

  // ----- Waiting -----
  // Before the first picture: the show's artwork and logo (like Stremio). Later pauses to load: just a small spinner.
  // Words only appear when something's wrong.
  const loading = $('.loading-screen')
  const showStatus = (text) => {
    const problem = /can't|couldn't|problem/i.test(text)
    if (!state.firstFrame || problem) {
      loading.hidden = false
      loading.querySelector('.loading-problem').textContent = problem ? text : ''
      loading.classList.toggle('stuck', problem)
      if (problem) { const other = loading.querySelector('.loading-other'); if (other) other.hidden = false }
    } else $('.status').hidden = false
  }
  const hideStatus = () => {
    $('.status').hidden = true
    if (state.firstFrame) loading.classList.add('gone')
  }
  timers.push(setTimeout(() => {
    if (state.firstFrame || state.closed) return
    const other = loading.querySelector('.loading-other')
    if (other) other.hidden = false
    const p = loading.querySelector('.loading-problem')
    if (!p.textContent) p.textContent = 'This source is slow to start.'
  }, 40000))
  timers.push(setInterval(async () => {
    if (state.firstFrame) return
    const job = (await api('/api/jobs').catch(() => [])).find((j) => j.key === key)
    if (job?.error) showStatus(`Problem: ${job.error}`)
  }, 2000))

  try {
    state.probe = await api(`/api/probe/${key}`, undefined, { wait: 150000 }) // a slow torrent gets time to start
  } catch (error) {
    if (!state.closed) showStatus(`Couldn't open this video: ${error.message}`)
    return
  }
  if (state.closed) return
  state.audio = pickAudio(state.probe.audio, info)
  // Shows and films in English (Korra, say), and anime watched with English audio: subtitles always start off (turning
  // them on lasts for that video only). Japanese audio keeps its own remembered choice (English, Japanese on hover).
  const track = state.probe.audio[state.audio]
  const labelled = track && track.language && track.language !== 'und'
  // An anime set to English counts as English when its track says so, has no label, or is the only one (some dub
  // files mislabel their one track as Japanese).
  state.english = info.type === 'anime'
    ? Boolean(info.dub) && (!labelled || isEnglish(track) || state.probe.audio.length === 1)
    : (labelled ? isEnglish(track) : /united states|united kingdom|usa|uk|canada|australia|new zealand|ireland/i.test(info.country || ''))
  state.modeKey = state.english ? 'subModeEnglish' : 'subMode'
  state.mode = state.english ? 'off' : localStorage.getItem(state.modeKey) || 'hover'
  state.skips = []
  // Recaps, openings and endings: from AniSkip for anime, introdb.app for TV shows. Marked on the seek bar, with a Skip button.
  const skipUrl = info.mal && info.episode ? `/api/skips?mal=${info.mal}&ep=${info.episode}&len=${state.probe.duration || 0}`
    : /^tt\d+:\d+:\d+$/.test(info.videoId || '') ? `/api/skips?video=${encodeURIComponent(info.videoId)}` : null
  // Where the databases have no intro (or, for TV, no recap), Kotatsu listens for them: it compares this episode with
  // a neighbouring one on your PC. That takes a little while; the marks appear when it's done.
  const listen = async () => {
    for (let tries = 0; tries < 100 && !state.closed; tries++) {
      const r = await api(`/api/skips/listen?key=${encodeURIComponent(key)}&at=${Math.round(position())}`).catch(() => null)
      if (!r) return
      if (!r.pending) {
        add(r.parts)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
  // First the chapter markers in the file itself (exact, from the release); then the databases; then listening —
  // each only adds the kinds of part not found already.
  const add = (list) => {
    const have = new Set((state.skips || []).map((s) => s.type.replace('mixed-', '')))
    const extra = (list || []).filter((p) => !have.has(p.type.replace('mixed-', '')))
    if (extra.length) { state.skips = [...(state.skips || []), ...extra]; drawMarks() }
  }
  state.skips = state.probe.parts || []
  drawMarks()
  const haveIntro = () => (state.skips || []).some((s) => s.type === 'op' || s.type === 'mixed-op')
  if (skipUrl) {
    api(skipUrl).then((s) => {
      add(s)
      if (!haveIntro()) listen()
    }).catch(() => { if (!haveIntro()) listen() })
  } else if ((info.type === 'anime' || info.type === 'series') && !haveIntro()) listen()
  state.tracks = pickTracks(state.probe.subs)

  // The player is fed by Kotatsu itself (MediaSource), so it never asks the server to jump around in the feed.
  // Each load starts a fresh feed from `at`; its pieces are placed at their real time in the movie.
  const AHEAD = 90 // seconds kept loaded in front of you; the feed pauses beyond that, so the torrent isn't raced
  const BEHIND = 45 // seconds kept behind you, so a quick rewind is instant

  async function load(at) {
    state.loadedAt = Date.now() // loading after a jump isn't the source stopping
    const mine = ++feed
    controller?.abort()
    controller = new AbortController()
    const signal = controller.signal
    const wanted = Math.max(0, Math.min(at, (state.probe.duration || at + 1) - 1))
    showStatus('Loading…')
    const source = new MediaSource()
    const oldUrl = video.src
    video.src = URL.createObjectURL(source)
    if (oldUrl.startsWith('blob:')) URL.revokeObjectURL(oldUrl)
    await new Promise((resolve) => source.addEventListener('sourceopen', resolve, { once: true }))
    if (mine !== feed) return
    let response
    try {
      response = await fetch(`/media/${key}?t=${wanted.toFixed(2)}&audio=${state.audio}&hevc=${can.hevc ? 1 : 0}&av1=${can.av1 ? 1 : 0}`, { signal })
    } catch {
      return
    }
    const start = Number(response.headers.get('X-Start')) || 0
    let buffer
    try {
      buffer = source.addSourceBuffer(`video/mp4; codecs="${response.headers.get('X-Codecs')}"`)
    } catch {
      controller.abort()
      // This PC can't show the HEVC video as it is; have it converted instead.
      if (can.hevc && state.probe.video?.codec === 'hevc') {
        can.hevc = false
        return load(wanted)
      }
      return showStatus("This video can't be played on this PC.")
    }
    buffer.timestampOffset = start
    source.duration = state.probe.duration || 1e6
    const reader = response.body.getReader()
    const waitForBuffer = () => new Promise((resolve) => (buffer.updating ? buffer.addEventListener('updateend', resolve, { once: true }) : resolve()))
    let first = true
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (mine !== feed) return reader.cancel().catch(() => {})
        if (done) break
        await waitForBuffer()
        // The player only holds so much video (Chromium's limit, around 150 MB). When it's full, drop what's behind
        // you; if that isn't enough (a high-bitrate scene), hold less ahead and wait for a moment of it to be watched.
        // (Giving up here stopped the feed for good, and the video sat buffering.)
        for (let tries = 0; ; tries++) {
          try {
            buffer.appendBuffer(value)
            break
          } catch (error) {
            if (error.name !== 'QuotaExceededError' || mine !== feed) throw error
            const behindFrom = buffer.buffered.length ? buffer.buffered.start(0) : video.currentTime
            const keep = tries === 0 ? 10 : 2
            if (video.currentTime - keep > behindFrom + 0.5) buffer.remove(0, Math.max(video.currentTime - keep, 0.1))
            else {
              state.ahead = Math.max(20, (state.ahead || AHEAD) - 15)
              await new Promise((resolve) => setTimeout(resolve, 1000))
              if (mine !== feed) return reader.cancel().catch(() => {})
            }
            await waitForBuffer()
          }
        }
        await waitForBuffer()
        if (first) {
          first = false
          if (wanted > start + 0.3) video.currentTime = wanted
          video.play().catch(() => {})
        }
        // Tidy up behind, and wait while plenty is loaded ahead.
        if (video.currentTime - BEHIND > start + 5 && buffer.buffered.length && buffer.buffered.start(0) < video.currentTime - BEHIND - 10) {
          buffer.remove(0, video.currentTime - BEHIND)
          await waitForBuffer()
        }
        while (mine === feed && buffer.buffered.length && buffer.buffered.end(buffer.buffered.length - 1) - video.currentTime > (state.ahead || AHEAD)) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
      }
      await waitForBuffer()
      // The feed ended well before the end of the video (ffmpeg stopped early): carry on from where it got to.
      const loadedTo = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : video.currentTime
      if (mine === feed && state.probe.duration && loadedTo < state.probe.duration - 30) return recover(loadedTo, 'ended early')
      if (mine === feed && source.readyState === 'open') source.endOfStream()
    } catch (error) {
      if (mine === feed && !signal.aborted) {
        console.log('feed stopped:', error.message)
        recover(video.currentTime, error.message)
      }
    }
  }
  // When the feed stops by itself, start it again from where you are, rather than sit buffering for ever.
  // At most three times a minute, so a video that really can't play doesn't loop.
  function recover(at, why) {
    const now = Date.now()
    state.recovers = [...(state.recovers || []).filter((t) => now - t < 60000), now]
    console.log('feed restarted:', why)
    if (state.recovers.length > 3 || state.closed) return showStatus('This video stopped loading. Try another source.')
    setTimeout(() => { if (!state.closed) load(Math.max(0, at - 1)) }, 1000)
  }

  video.addEventListener('playing', () => {
    if (!state.firstFrame) {
      state.firstFrame = true
      console.log(`playing after ${((performance.now() - state.opened) / 1000).toFixed(1)}s`)
    }
    hideStatus()
  })
  video.addEventListener('seeking', () => { state.jumpedAt = Date.now() })
  video.addEventListener('waiting', () => {
    showStatus('Loading…')
    // Stopping to load again and again (a weak torrent): offer another source, once per video unless it's closed.
    // Loading after you skip ahead or back is you, not the source, so the 30 s after any jump don't count.
    if (!state.firstFrame || Date.now() - Math.max(state.loadedAt || 0, state.jumpedAt || 0) < 30000) return
    const now = Date.now()
    state.stalls = [...(state.stalls || []).filter((t) => now - t < 120000), now]
    const note = $('.stall-note')
    if (note && state.stalls.length >= 3 && !state.stallDismissed) note.hidden = false
  })
  // Jumping while paused: the picture is ready even though nothing is "playing".
  video.addEventListener('canplay', () => { if (video.paused) hideStatus() })
  video.addEventListener('play', () => { el.querySelectorAll('[data-p="toggle"]').forEach((b) => { b.innerHTML = icons.pause }) })
  video.addEventListener('pause', () => { el.querySelectorAll('[data-p="toggle"]').forEach((b) => { b.innerHTML = icons.play }) })
  video.addEventListener('error', () => {
    if (state.closed || !video.src) return
    // The PC said it could show the HEVC video, then couldn't decode it; convert it instead.
    if (can.hevc && state.probe.video?.codec === 'hevc') {
      can.hevc = false
      return load(position())
    }
    showStatus("This video can't be played on this PC.")
  })

  // Jumps inside what's already loaded when it can, else starts a new feed from there.
  function seek(to) {
    to = Math.max(0, Math.min(to, (state.probe.duration || to + 1) - 0.5))
    for (let i = 0; i < video.buffered.length; i++) {
      if (to >= video.buffered.start(i) && to <= video.buffered.end(i) - 0.5) {
        video.currentTime = to
        return
      }
    }
    load(to)
  }

  // ----- Subtitles -----
  async function fetchSubs() {
    for (const slot of ['ja', 'en']) {
      const n = state.tracks[slot]
      if (n === null || state.complete[slot]) continue
      const reply = await api(`/api/subs/${key}?track=${n}`).catch(() => null)
      if (!reply) continue
      if (reply.cues.length >= state.cues[slot].length) state.cues[slot] = reply.cues
      state.complete[slot] = reply.complete
    }
    // The unlabelled track taken as English is really Japanese: it's the Japanese one.
    if (state.tracks.guessedEn && state.tracks.ja === null && looksJapanese(state.cues.en)) {
      state.tracks = { ja: state.tracks.en, en: null, guessedEn: false }
      state.cues.ja = state.cues.en
      state.complete.ja = state.complete.en
      state.cues.en = []
    }
    // No Japanese inside the file: ask Anki Card Miner (beside the file, or Jimaku), the same as the Seanime plugin.
    if (state.tracks.ja === null && !state.askedMiner && !info.private) {
      state.askedMiner = true
      const reply = await api(`/api/japanese/${key}`).catch(() => null)
      if (reply?.cues?.length) {
        state.cues.ja = reply.cues
        state.complete.ja = true
        state.tracks.ja = 'miner'
      }
    }
    // Still none, for an anime: Jimaku (needs your free Jimaku key in Settings).
    if (state.tracks.ja === null && !state.askedJimaku && info.type === 'anime') {
      state.askedJimaku = true
      const reply = await api(`/api/jimaku/${key}`).catch(() => null)
      if (reply?.cues?.length) {
        state.cues.ja = reply.cues
        state.complete.ja = true
        state.tracks.ja = 'jimaku'
      }
    }
    // Still none, for a movie or show: OpenSubtitles.
    if (state.tracks.ja === null && !state.askedOpenSubs && (info.type === 'movie' || info.type === 'series')) {
      state.askedOpenSubs = true
      const reply = await api(`/api/opensubs/${key}`).catch(() => null)
      if (reply?.cues?.length) {
        state.cues.ja = reply.cues
        state.complete.ja = true
        state.tracks.ja = 'opensubs'
      }
    }
    // Japanese lines from elsewhere (Jimaku, Anki Card Miner, OpenSubtitles) are often timed for another release, a few
    // seconds out: they're lined up with this video's English lines once there are enough of both.
    if (!state.aligned && typeof state.tracks.ja === 'string' && state.cues.ja.length >= 20 && state.cues.en.length >= 20) {
      state.aligned = true
      const offset = alignOffset(state.cues.ja, state.cues.en)
      if (offset) state.cues.ja = state.cues.ja.map((c) => ({ ...c, start: c.start + offset, end: c.end + offset }))
    }
    // Kotatsu keeps a copy of the lines, so Anki Card Miner can save lines while streaming too.
    sendCues()
    $('.hover-zone').hidden = !(state.mode === 'hover' && state.cues.ja.length)
  }
  fetchSubs()
  timers.push(setInterval(fetchSubs, 2500))

  // The lines with your timing applied, so a line saved to Anki Card Miner lines up with what you saw.
  function sendCues(force = false) {
    const counts = `${state.cues.ja.length}/${state.cues.en.length}/${state.shift}`
    if (counts === state.sentCounts && !force) return
    state.sentCounts = counts
    const moved = (list) => (state.shift ? list.map((c) => ({ ...c, start: c.start + state.shift, end: c.end + state.shift })) : list)
    api(`/api/player-subs/${key}`, { ja: moved(state.cues.ja), en: moved(state.cues.en) }).catch(() => {})
  }

  const subsBox = $('.subs')
  function drawSubs() {
    const t = position() - state.shift
    const ja = state.cues.ja.length ? cueAt(state.cues.ja, t) : ''
    const en = state.cues.en.length ? cueAt(state.cues.en, t) : ''
    let lines = []
    if (state.mode === 'both') lines = [['ja', ja], ['en', en]]
    else if (state.mode === 'ja') lines = [['ja', ja]]
    else if (state.mode === 'hover') lines = state.hovering && state.cues.ja.length ? [['ja', ja]] : state.cues.en.length ? [['en', en]] : [['ja', ja]]
    const html = lines.filter(([, text]) => text).map(([cls, text]) => `<div class="line ${cls}" lang="${cls}">${esc(text)}</div>`).join('')
    if (subsBox.innerHTML !== html) subsBox.innerHTML = html
  }

  const zone = $('.hover-zone')
  zone.addEventListener('mouseenter', () => { state.hovering = true; drawSubs() })
  zone.addEventListener('mouseleave', () => { state.hovering = false; drawSubs() })
  zone.addEventListener('click', () => (video.paused ? video.play() : video.pause()))

  // ----- Controls -----
  const seekBar = $('.seek')
  function drawTime() {
    const t = position()
    const d = state.probe.duration || 0
    const pct = d ? Math.min(t / d, 1) * 100 : 0
    if (!state.dragging) {
      $('.seek .done').style.width = `${pct}%`
      $('.seek .knob').style.left = `${pct}%`
    }
    $('.time').textContent = `${clock(t)} / ${clock(d)}`
    seekBar.setAttribute('aria-valuenow', Math.round(t))
    drawSubs()
    drawSkip(t, d)
  }

  // The parts on the seek bar (hover one to see what it is).
  function drawMarks() {
    const d = state.probe?.duration
    const box = $('.seek .marks')
    if (!box || !d) return
    box.innerHTML = (state.skips || []).filter((s) => s.end > s.start).map((s) => `<i class="mark ${s.type}" style="left:${(s.start / d) * 100}%;width:${((s.end - s.start) / d) * 100}%"
      title="${PART_NAME[s.type] || 'Skippable'} · ${clock(s.start)}–${clock(s.end)}"></i>`).join('')
  }

  // ----- Skip opening / ending, and Next episode -----
  // The skip button shows during an opening or ending (times from AniSkip). Near the end (the ending, or the last 30 seconds)
  // the Next episode card appears. It never plays the next episode by itself: only Play now does (user asked, 2026-11-07).
  const skipBtn = $('.skip-btn')
  const card = $('.next-card')
  function drawSkip(t, d) {
    const part = (state.skips || []).find((s) => t >= s.start && t < s.end - 1)
    const label = part ? SKIP_LABEL[part.type] || 'Skip' : ''
    if (skipBtn.textContent !== label) skipBtn.textContent = label
    skipBtn.hidden = !part || (part.type === 'ed' && !card.hidden)
    skipBtn.dataset.to = part ? part.end : ''
    if (!next || !d) return
    const ending = (state.skips || []).find((s) => s.type === 'ed' || s.type === 'mixed-ed')
    const from = ending && ending.start > d * 0.5 ? ending.start : d - 30
    if (t >= from && !state.stayed && card.hidden && !state.goingNext) {
      card.hidden = false
    } else if (t < from - 2) {
      // Went back before the end: put the card away (and let it come back next time).
      if (!card.hidden) hideNext()
      state.stayed = false
    }
  }
  function hideNext() {
    card.hidden = true
  }
  async function playNext() {
    if (!next || state.goingNext) return
    state.goingNext = true
    hideNext()
    await next.play()
  }
  // At the very end, offer the next episode rather than starting it.
  video.addEventListener('ended', () => { if (next && !state.goingNext) card.hidden = false })
  timers.push(setInterval(drawTime, 120))

  const fraction = (e) => {
    const r = seekBar.getBoundingClientRect()
    return Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1)
  }
  seekBar.addEventListener('mousemove', (e) => {
    const tip = $('.hover-time')
    tip.hidden = false
    tip.style.left = `${fraction(e) * 100}%`
    tip.textContent = clock(fraction(e) * state.probe.duration)
  })
  seekBar.addEventListener('mouseleave', () => { $('.hover-time').hidden = true })
  seekBar.addEventListener('mousedown', (e) => {
    state.dragging = true
    const move = (ev) => {
      const pct = fraction(ev) * 100
      $('.seek .done').style.width = `${pct}%`
      $('.seek .knob').style.left = `${pct}%`
    }
    const up = (ev) => {
      state.dragging = false
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
      seek(fraction(ev) * state.probe.duration)
    }
    move(e)
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  })

  function wake() {
    el.classList.remove('idle')
    clearTimeout(state.idleTimer)
    state.idleTimer = setTimeout(() => {
      if (!video.paused && $('.menu').hidden) el.classList.add('idle')
    }, 2500)
  }
  el.addEventListener('mousemove', wake)
  wake()

  function showMenu(kind) {
    const menu = $('.menu')
    if (!menu.hidden && menu.dataset.kind === kind) {
      menu.hidden = true
      return
    }
    menu.dataset.kind = kind
    if (kind === 'audio') {
      // A track with no language label is named from the release when that says ("Japanese Audio", "Eng Dub").
      const release = `${stream?.release || ''} ${stream?.filename || ''}`
      const audioName = (t) => {
        if (t.language && t.language !== 'und') return trackName(t)
        const only = state.probe.audio.length === 1
        const guess = only && /japanese[ ._-]?audio|\bjpn?\b|\bjap\b/i.test(release) ? 'Japanese'
          : only && /english[ ._-]?(audio|dub)|\beng[ ._-]?dub\b/i.test(release) ? 'English' : 'Unlabelled'
        return t.title && !t.title.toLowerCase().includes(guess.toLowerCase()) ? `${guess} · ${t.title}` : guess
      }
      menu.innerHTML = '<h3>Audio</h3>' + (state.probe.audio.length
        ? state.probe.audio.map((t, i) => `<button class="${i === state.audio ? 'on' : ''}" data-audio="${i}">${esc(audioName(t))}</button>`).join('')
          + (state.probe.audio.length === 1 ? '<h3>Only one audio track in this video</h3>' : '')
        : '<h3>No audio tracks</h3>')
    } else {
      const has = (slot) => Boolean(state.cues[slot].length || state.tracks[slot] !== null)
      const en = has('en')
      const ja = has('ja')
      const none = 'None found for this video'
      // Each choice says what you'll see; ones this video can't do are greyed out with the reason.
      const choices = [
        ['hover', 'English', !en ? none : ja ? 'Japanese when you hover' : ''],
        ['ja', 'Japanese', !ja ? none : ''],
        ['both', 'Japanese and English', !ja || !en ? (!ja ? 'No Japanese found for this video' : 'No English found for this video') : ''],
        ['off', 'Off', ''],
      ]
      const disabled = (mode) => (mode === 'hover' && !en) || (mode === 'ja' && !ja) || (mode === 'both' && (!ja || !en))
      const row = ([mode, label, note]) => `<button class="choice ${mode === state.mode ? 'on' : ''}" data-mode="${mode}" ${disabled(mode) ? 'disabled' : ''} aria-pressed="${mode === state.mode}">
          <i class="tick" aria-hidden="true">${mode === state.mode ? '✓' : ''}</i><span><b>${label}</b>${note ? `<small>${note}</small>` : ''}</span></button>`
      const shown = state.shift === 0 ? 'On time' : `${state.shift > 0 ? 'Later' : 'Earlier'} by ${Math.abs(state.shift).toFixed(1)} s`
      menu.innerHTML = '<h3>Subtitles</h3>' + choices.map(row).join('')
        + `<div class="menu-sep"></div><h3>Timing</h3><div class="sub-timing"><button data-shift="-0.5" aria-label="Subtitles 0.5 seconds earlier">−</button><span>${shown}</span><button data-shift="0.5" aria-label="Subtitles 0.5 seconds later">+</button>${state.shift ? '<button class="reset" data-shift="reset">Reset</button>' : ''}</div>`
    }
    menu.hidden = false
  }

  $('.menu').addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.audio !== undefined) {
      state.audio = Number(b.dataset.audio)
      load(position())
    }
    if (b.dataset.mode) {
      state.mode = b.dataset.mode
      localStorage.setItem(state.modeKey || 'subMode', state.mode)
      $('.hover-zone').hidden = !(state.mode === 'hover' && state.cues.ja.length)
      drawSubs()
    }
    if (b.dataset.shift) {
      // Timing: the menu stays open so it can be nudged a few times (and the player mustn't treat this as a click outside it).
      e.stopPropagation()
      state.shift = b.dataset.shift === 'reset' ? 0 : Math.round((state.shift + Number(b.dataset.shift)) * 10) / 10
      localStorage.setItem(`subShift:${info.videoId || key}`, String(state.shift))
      drawSubs()
      sendCues(true)
      $('.menu').hidden = true
      showMenu('subs')
      return
    }
    $('.menu').hidden = true
  })

  async function saveLine() {
    const reply = await api('/api/save-line', { key, currentTime: position(), paused: video.paused, shift: state.shift }).catch((e) => ({ error: e.message }))
    if (reply.error) toast(reply.error, 'bad')
  }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]')
    if (!b) {
      if (e.target === video) video.paused ? video.play() : video.pause()
      if (!e.target.closest('.menu')) $('.menu').hidden = true
      return
    }
    const action = b.dataset.p
    if (action === 'close') return
    if (action === 'stall-ok') {
      state.stallDismissed = true
      $('.stall-note').hidden = true
      return
    }
    if (action === 'other-source') return // wired when the player opens
    if (action === 'toggle') video.paused ? video.play() : video.pause()
    else if (action === 'back') seek(position() - 10)
    else if (action === 'forward') seek(position() + 10)
    else if (action === 'fullscreen') window.kotatsu.toggleFullscreen()
    else if (action === 'audio' || action === 'subs') showMenu(action)
    else if (action === 'save') saveLine()
    else if (action === 'skip' && b.dataset.to) seek(Number(b.dataset.to))
    else if (action === 'next') playNext()
    else if (action === 'stay') { state.stayed = true; hideNext() }
    else if (action === 'mute') toggleMute()
    else if (action === 'mini') setMini(true)
    else if (action === 'expand') setMini(false)
  })
  // The mini player: the video carries on in a small window in the corner while you use the rest of Kotatsu.
  function setMini(on) {
    if (on) window.kotatsu.leaveFullscreen()
    $('.menu').hidden = true
    el.classList.toggle('mini', on)
    el.classList.remove('idle')
    if (!on) el.focus()
  }
  video.addEventListener('dblclick', () => (el.classList.contains('mini') ? setMini(false) : window.kotatsu.toggleFullscreen()))

  function onKey(e) {
    if (el.classList.contains('mini')) return // the rest of Kotatsu has the keyboard
    if (e.target.matches('input:not([type=range])')) return
    if (e.target.matches('input[type=range]')) e.target.blur()
    const handled = {
      ' ': () => (video.paused ? video.play() : video.pause()),
      k: () => (video.paused ? video.play() : video.pause()),
      ArrowLeft: () => seek(position() - 10),
      ArrowRight: () => seek(position() + 10),
      ArrowUp: () => setVolume(video.volume + 0.05),
      ArrowDown: () => setVolume(video.volume - 0.05),
      m: () => toggleMute(),
      f: () => window.kotatsu.toggleFullscreen(),
      Escape: () => close(),
    }[e.key]
    if (handled) {
      e.preventDefault()
      wake()
      handled()
    }
  }
  document.removeEventListener('keydown', earlyEscape)
  document.addEventListener('keydown', onKey)

  // ----- Anki Card Miner and progress -----
  timers.push(setInterval(async () => {
    if (!video.src) return
    const reply = await api('/api/now', { key, currentTime: position(), paused: video.paused, shift: state.shift }).catch(() => null)
    for (const message of reply?.messages || []) toast(message, message.startsWith('Saved') ? 'good' : 'bad')
  }, 1000))

  async function saveProgress() {
    if (!info.id || !state.probe?.duration || position() < 5) return
    const reply = await api('/api/progress', { ...info, position: position(), duration: state.probe.duration, stream }).catch(() => null)
    if (reply?.synced?.status) toast(reply.synced.finished ? `AniList updated: episode ${reply.synced.progress} watched${reply.synced.status === 'COMPLETED' ? ' · Completed' : ''}` : `AniList updated: ${reply.synced.status === 'REPEATING' ? 'Rewatching' : 'Watching'}`, 'good')
    else if (reply?.synced?.error) toast(`Couldn't update AniList: ${reply.synced.error}`, 'bad')
  }
  timers.push(setInterval(saveProgress, 5000))

  async function close() {
    if (state.closed) return
    state.closed = true
    timers.forEach(clearInterval)
    clearTimeout(state.idleTimer)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('keydown', earlyEscape)
    await saveProgress()
    feed++
    controller?.abort()
    video.pause()
    video.removeAttribute('src')
    video.load()
    root.innerHTML = ''
    open = null
    window.kotatsu.leaveFullscreen()
    const closed = await api(`/api/jobs/${key}/close`, {}).catch(() => null)
    if (closed?.recycled) toast(`Moved ${closed.recycled} to the Recycle Bin`, 'good')
    onClose?.()
  }
  open = { close, state, video }
  window.kotatsuPlayer = open // for development checks

  load(resumeAt > 30 ? resumeAt - 3 : 0)
}
