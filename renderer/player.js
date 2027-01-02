// The built-in player. The server sends the video from any spot; seeking far asks for a new start.
// Subtitles are drawn by Kotatsu itself: English normally, and Japanese while the pointer is over them
// (the same hover as Anki Card Miner's Seanime plugin). The subtitle menu can also show Japanese only, both, or none.
import { api, esc, toast, clock } from './app.js'
import { icons } from './icons.js'
import { isPhone, standalone, nativePlay } from './phone.js'
import { episodeWords, isOpen, setOpen } from './words.js'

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
// Forced lines: an English track with only the parts not in English (the Thai in Thirteen Lives, say), shown for
// English-audio films even with subtitles off. Marked forced, or named so; with English audio, a file with two
// English tracks often has no mark at all (Amazon rips: the default one is the forced one), so that one is guessed and
// checked once its lines arrive (fetchSubs drops the guess if it has about as many lines as the other).
function pickTracks(subs, englishAudio) {
  const ja = subs.filter(isJapanese).sort((a, b) => plain(b) - plain(a))[0]
  const english = subs.filter(isEnglish)
  let forced = english.find((t) => t.forced || /forced|foreign/i.test(t.title))
  const guessedForced = !forced && englishAudio && english.length >= 2 && english.filter((t) => t.default).length === 1
  if (guessedForced) forced = english.find((t) => t.default)
  const en = english.filter((t) => t !== forced).sort((a, b) => plain(b) - plain(a))[0]
    || subs.filter((t) => unlabelled(t) && !isJapanese(t) && t.n !== ja?.n).sort((a, b) => plain(b) - plain(a))[0]
  return { ja: ja ? ja.n : null, en: en ? en.n : null, guessedEn: Boolean(en && !isEnglish(en)), forced: forced ? forced.n : null, guessedForced }
}
const looksJapanese = (cues) => cues.length >= 5 && cues.filter((c) => /[぀-ヿ一-鿿]/.test(c.text)).length > cues.length * 0.5

// A country's own language, as audio tracks label it (ISO codes, or a title like "Korean").
export const ORIGINAL_AUDIO = [[/korea/i, /^(kor|ko)$|korean/i], [/china|taiwan|hong kong/i, /^(chi|zho|zh|cmn|yue)$|chinese|mandarin|cantonese/i],
  [/france|belgium/i, /^(fre|fra|fr)$|french/i], [/spain|mexico|argentina|colombia/i, /^(spa|es)$|spanish/i], [/germany|austria/i, /^(ger|deu|de)$|german/i],
  [/italy/i, /^(ita|it)$|italian/i], [/brazil|portugal/i, /^(por|pt)$|portug/i], [/india/i, /^(hin|hi|tam|ta|tel|te)$|hindi|tamil|telugu/i],
  [/russia/i, /^(rus|ru)$|russian/i], [/turkey/i, /^(tur|tr)$|turkish/i], [/poland/i, /^(pol|pl)$|polish/i], [/denmark/i, /^(dan|da)$|danish/i],
  [/sweden/i, /^(swe|sv)$|swedish/i], [/norway/i, /^(nor|nob|nb|no)$|norwegian/i], [/thailand/i, /^(tha|th)$|thai/i], [/netherlands/i, /^(dut|nld|nl)$|dutch/i]]
// The original language by default: a track called "Original", else Japanese for Japanese titles, else the file's default.
function pickAudio(audio, info) {
  if (!audio.length) return 0
  const at = (test) => audio.findIndex(test)
  let n = info.dub ? at(isEnglish) : -1
  if (n < 0) n = at((t) => /original/i.test(t.title))
  if (n < 0 && (info.kind === 'anime' || /japan/i.test(info.country || ''))) n = at(isJapanese)
  if (n < 0 && /united states|united kingdom|usa|uk|canada|australia/i.test(info.country || '')) n = at(isEnglish)
  // Any other country: its own language (Korean for a Korean show), so a dub listed first doesn't win.
  const own = ORIGINAL_AUDIO.find(([re]) => re.test(info.country || ''))?.[1]
  if (n < 0 && own) n = at((t) => own.test(t.language) || own.test(t.title || ''))
  // Not labelled: English rather than whatever dub the file starts on (an Italian "ITA.ENG" release, say).
  if (n < 0 && audio.some((t) => t.language && t.language !== 'und')) n = at(isEnglish)
  if (n < 0) n = at((t) => t.default)
  return Math.max(n, 0)
}

function trackName(t) {
  const language = LANGUAGES[t.language] || (t.language ? t.language.toUpperCase() : 'Track')
  return t.title && !t.title.toLowerCase().includes(language.toLowerCase()) ? `${language} · ${t.title}` : language
}

const SKIP_LABEL = { op: 'Skip opening', 'mixed-op': 'Skip opening', ed: 'Skip ending', 'mixed-ed': 'Skip ending', recap: 'Skip recap', preview: 'Skip preview' }
const PART_NAME = { op: 'Opening', 'mixed-op': 'Opening', ed: 'Ending', 'mixed-ed': 'Ending', recap: 'Recap', preview: 'Preview' }

// How far each line of one set has to move so it starts when the matching line of the other set does (most lines of a
// scene start together in both languages). Japanese files from elsewhere are timed for another release: usually a
// steady few seconds out, and sometimes by a different amount in part of the episode (a longer sponsor card, a cut
// before the opening). So: one amount for the whole episode, which most lines must agree on, and then any stretch
// that clearly fits a different amount gets its own. Returns seconds to add per line, or null to leave them be.
function alignMoves(move, to) {
  if (move.length < 20 || to.length < 20) return null
  const REACH = 90 // seconds either way the whole file may be out
  const NEAR = 200 // tenths of a second a stretch may differ from the rest
  const starts = to.map((c) => c.start)
  // Each line's possible moves, in tenths of a second.
  let first = 0
  const options = move.map((c) => {
    while (first < starts.length && starts[first] < c.start - REACH) first++
    const bins = new Set()
    for (let i = first; i < starts.length && starts[i] <= c.start + REACH; i++) bins.add(Math.round((starts[i] - c.start) * 10))
    return bins
  })
  const tally = (lines) => {
    const votes = new Map()
    for (const i of lines) for (const b of options[i]) votes.set(b, (votes.get(b) || 0) + 1)
    return votes
  }
  const at = (votes, b) => (votes.get(b) || 0) + (votes.get(b - 1) || 0) + (votes.get(b + 1) || 0)
  // The move most lines agree on (between equals, the smaller one), among the moves `allowed`.
  const top = (votes, allowed) => {
    let bin = 0
    let most = 0
    for (const b of votes.keys()) {
      if (!allowed(b)) continue
      const n = at(votes, b)
      if (n > most || (n === most && Math.abs(b) < Math.abs(bin))) { most = n; bin = b }
    }
    return { bin, most }
  }
  // Only the part the other set has lines for counts (while streaming, that's as far as the video has been read).
  const covered = []
  for (let i = 0; i < move.length; i++) if (move[i].start >= starts[0] - 10 && move[i].start <= starts[starts.length - 1] + 10) covered.push(i)
  if (covered.length < 15) return null
  const all = tally(covered)
  const whole = top(all, () => true)
  // It has to stand well clear of what chance gives (a track full of signs and song lines "matches" everywhere).
  const chance = top(all, (b) => Math.abs(b - whole.bin) > NEAR).most
  if (whole.most < Math.max(8, covered.length * 0.15) || whole.most < chance * 1.6) return null

  // Each line's own stretch: the lines within a minute of it.
  const SPAN = 60
  const local = new Array(move.length).fill(whole.bin)
  let lo = 0
  let hi = 0
  for (const i of covered) {
    while (covered[lo] !== undefined && move[covered[lo]].start < move[i].start - SPAN) lo++
    while (hi < covered.length && move[covered[hi]].start <= move[i].start + SPAN) hi++
    const lines = covered.slice(lo, hi)
    if (lines.length < 8) continue
    const votes = tally(lines)
    const here = top(votes, (b) => Math.abs(b - whole.bin) <= NEAR)
    if (Math.abs(here.bin - whole.bin) >= 10 && here.most >= Math.max(5, lines.length * 0.3) && here.most >= at(votes, whole.bin) * 1.5 + 2) local[i] = here.bin
  }
  // Steadied: each line goes with most of the lines within half a minute of it, and a few odd lines in a row
  // (fewer than six) go with the lines before them.
  const steady = local.slice()
  let from = 0
  let upTo = 0
  for (const i of covered) {
    while (move[covered[from]].start < move[i].start - 30) from++
    while (upTo < covered.length && move[covered[upTo]].start <= move[i].start + 30) upTo++
    const count = new Map()
    for (let k = from; k < upTo; k++) count.set(local[covered[k]], (count.get(local[covered[k]]) || 0) + 1)
    let most = 0
    for (const [bin, n] of count) if (n > most || (n === most && bin === local[i])) { most = n; steady[i] = bin }
  }
  for (let k = 0; k < covered.length;) {
    let end = k
    while (end < covered.length && steady[covered[end]] === steady[covered[k]]) end++
    if (end - k < 6 && k > 0) for (let j = k; j < end; j++) steady[covered[j]] = steady[covered[k - 1]]
    k = end
  }
  // Lines past what's been read so far go with the last line that has been.
  const last = covered[covered.length - 1]
  for (let i = last + 1; i < move.length; i++) steady[i] = steady[last]
  for (let i = covered[0] - 1; i >= 0; i--) steady[i] = steady[covered[0]]
  // Right where the amount changes, a line belongs to whichever side it actually fits.
  const fits = (i, bin) => options[i].has(bin) || options[i].has(bin - 1) || options[i].has(bin + 1) || options[i].has(bin - 2) || options[i].has(bin + 2)
  const settled = steady.slice()
  for (let i = 0; i < move.length; i++) {
    if (fits(i, steady[i])) continue
    for (const j of [i - 1, i + 1, i - 2, i + 2, i - 3, i + 3, i - 4, i + 4, i - 5, i + 5, i - 6, i + 6]) {
      if (j >= 0 && j < move.length && steady[j] !== steady[i] && fits(i, steady[j])) { settled[i] = steady[j]; break }
    }
  }
  // Each amount to the hundredth of a second: the middle of what its lines say.
  const exact = new Map()
  for (const bin of new Set(settled)) {
    const said = []
    for (let i = 0; i < move.length; i++) {
      if (settled[i] !== bin) continue
      for (const t of starts) {
        const d = t - move[i].start
        if (d > bin / 10 + 0.2) break
        if (d >= bin / 10 - 0.2) said.push(d)
      }
    }
    said.sort((a, b) => a - b)
    const middle = said.length ? said[said.length >> 1] : bin / 10
    exact.set(bin, Math.abs(middle) < 0.25 ? 0 : Math.round(middle * 100) / 100)
  }
  const moves = settled.map((bin) => exact.get(bin))
  return moves.some(Boolean) ? moves : null
}
function alignCues(move, to) {
  const moves = alignMoves(move, to)
  if (!moves) return move
  return move.map((c, i) => (moves[i] ? { ...c, start: c.start + moves[i], end: c.end + moves[i] } : c)).sort((a, b) => a.start - b.start)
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

// prepare: when Play still has to find the source, an async function giving { key, stream }. The player opens straight
// away on its loading screen while that runs, so pressing Play always shows something.
// Logos saved before Kotatsu picked English ones point at metahub; they go through Kotatsu too.
const englishLogo = (url) => url.replace(/^https:\/\/images\.metahub\.space\/logo\/\w+\/(tt\d+)\/img$/, '/api/logo/$1')
export async function openPlayer(args) {
  let { key, url = null, pcKey = null, info, stream, resumeAt, next = null, otherSource = null, onClose, prepare = null, skip = [] } = args
  window.dispatchEvent(new Event('kotatsu-played')) // pages kept for Back are out of date once something plays
  // Another video straight away (Play now, another source): stay full screen on the same screen. Leaving full screen
  // and putting the old main display back in between moved the window to a different monitor.
  if (open) await open.close(false, true)
  // The phone app plays videos in Android's own player.
  if (standalone && prepare) {
    // The same loading screen as on the PC while the source is found, then Android's player takes over.
    const holder = document.getElementById('player-root')
    let cancelled = false
    holder.innerHTML = `<div class="player"><div class="loading-screen" ${info.background ? `style="--art:url('${esc(info.background).replace(/'/g, '%27')}')"` : ''}>
      <button class="pbtn loading-back" aria-label="Back">${icons.back}</button>
      <div class="loading-inner"><h1 class="loading-title">${esc(info.name || '')}</h1><div class="loading-bar"><i></i></div><span class="loading-problem"></span></div></div></div>`
    holder.querySelector('.loading-back').addEventListener('click', () => { cancelled = true; holder.innerHTML = '' })
    try {
      const got = await prepare(skip)
      ;({ key, stream } = got)
      if (got.url) url = got.url // a video the phone plays straight from a link (web videos from the PC)
    } catch (error) {
      if (cancelled) return
      const m = error.message || 'something went wrong'
      holder.querySelector('.loading-problem').textContent = /can't|couldn't/i.test(m) ? m : `Couldn't open this video: ${m}`
      holder.querySelector('.loading-screen').classList.add('stuck')
      return
    }
    if (cancelled) { if (key) api(`/api/jobs/${key}/close`, {}).catch(() => {}); return }
    holder.innerHTML = ''
    if (!key && !url) return
  }
  // The phone's player: a source that sends next to nothing is swapped for the next one by itself (as below).
  const retry = prepare && stream?.infoHash && !stream.picked && skip.length < 2 ? () => openPlayer({ ...args, skip: [...skip, stream.infoHash] }) : null
  if (standalone) { open = nativePlay({ key, url, pcKey, retry, info, stream, resumeAt, next, otherSource, onClose: () => { open = null; onClose?.() } }); return open }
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
        ${info.logo ? `<img class="loading-logo" src="${esc(englishLogo(info.logo))}" alt="${esc(info.name || '')}" onerror="this.replaceWith(Object.assign(document.createElement('h1'),{className:'loading-title',textContent:this.alt}))">`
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
        ${next ? `<button class="pbtn" data-p="next" aria-label="Next episode" title="Next episode: ${esc(next.label || '')} (N)">${icons.nextEpisode}</button>` : ''}
        <span class="time">0:00 / 0:00</span>
        <div class="grow"></div>
        <button class="pbtn" data-p="words" aria-label="Words" aria-pressed="false" hidden>${icons.words}</button>
        <button class="pbtn" data-p="save" aria-label="Save line to Anki Card Miner" title="Save this line to Anki (S)">${icons.save}</button>
        <div class="dl-progress" hidden tabindex="0" aria-label="Download progress">${icons.download}<span class="dl-pct">0%</span><div class="dl-pop"></div></div>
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
      <span class="next-over">Next episode</span><b class="next-name">${esc(next?.label || '')}${next?.filler ? '<i class="filler">Filler</i>' : ''}</b>
      <div class="next-buttons"><button class="btn small primary" data-p="next">${icons.play}Play now</button>
      ${next?.skipFiller ? `<button class="btn small" data-p="skip-filler" title="Play ${esc(next.skipFiller.label)}">Skip filler</button>` : ''}
      <button class="btn small" data-p="stay">Cancel</button><button class="btn small" data-p="words" hidden>Words</button></div>
    </div>
    <aside class="words-panel" aria-label="Words"><div class="words-hide"><button class="pbtn" data-p="words" aria-label="Hide words">${icons.back}</button></div><div class="words-box" hidden></div></aside>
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
    tracks: { ja: null, en: null, forced: null }, cues: { ja: [], en: [], forced: [] }, complete: { ja: false, en: false, forced: false },
    hovering: false, closed: false, idleTimer: null, dragging: false, opened: performance.now(),
    // Subtitle timing, for subtitles made for a slightly different release (remembered for this video).
    shift: Number(localStorage.getItem(`subShift:${info.videoId || key || ''}`)) || 0,
  }
  // A styled English track (.ass, as fansubs make them), drawn by JASSUB the way it was made (see fetchStyled).
  const styled = { sub: null, text: '', loading: false, fonts: null, complete: false }
  // While a jump is loading the video's own clock reads 0:00, so the spot being loaded counts instead (pressing
  // Forward 10 s again before it had loaded used to jump to 0:10).
  const position = () => state.pending ?? (video.currentTime || 0)
  const currentPosition = position // (saveNow has its own position(): the spot passed in, else this)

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
  // The episode's words (renderer/words.js), beside the picture: it gets smaller, and carries on playing. Counted once the
  // video is going, so it never holds up the start. The buttons for it only show when there's a count,
  // or a reason there isn't one.
  // Only with Japanese audio, as on the anime's page: called again when the audio track changes.
  // The panel is closed until you press Words, and then as you last left it, for the next episode too.
  let words = null
  function stopWords() {
    words?.stop()
    words = null
    $('.words-panel .words-box').hidden = true
    el.querySelectorAll('[data-p="words"]').forEach((b) => { b.hidden = true })
    openWords(false)
  }
  function startWords() {
    if (isPhone || info.type !== 'anime' || !info.anilistId || !info.episode || info.private) return
    const { audio } = state.probe
    const track = audio[state.audio]
    const labelled = track?.language && track.language !== 'und'
    if (info.dub && audio.length === 1 ? true : labelled ? !isJapanese(track) : info.dub) return stopWords()
    if (words) return
    words = episodeWords($('.words-panel .words-box'), {
      id: info.anilistId, episode: info.episode, title: info.name,
      coming: () => state.tracks.ja !== null && !state.complete.ja,
      onChange: (there) => {
        el.querySelectorAll('[data-p="words"]').forEach((b) => { b.hidden = !there })
        openWords(there && isOpen('player'))
      },
    })
  }
  function openWords(on) {
    el.classList.toggle('words-open', on)
    $('.controls [data-p="words"]').setAttribute('aria-pressed', String(on))
  }
  // Switched on or off in Settings while this plays on in the mini player.
  const wordsSwitched = () => { stopWords(); if (state.firstFrame) startWords() }
  window.addEventListener('kotatsu-words', wordsSwitched)
  // Set up before anything waits, so Back works while the video is still loading.
  let feed = 0
  let controller = null
  let savedAt = -1
  // One save at a time, and closing waits for the one under way: a finished episode's save (AniList, the next episode)
  // takes a few seconds, and Home redrawn before it lands showed the old episode.
  let saving = Promise.resolve()
  // Back and Escape work even while the video is still being found.
  open = { close, state, video }
  // () => close(), not close: the click itself was taken as "switching" to another video, so Back never drew the page
  // again and Home kept showing the episode before (user saw it, 2026-12-15).
  el.querySelectorAll('[data-p="close"]').forEach((b) => b.addEventListener('click', () => close()))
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
  if (prepare) {
    try { ({ key, stream } = await prepare(skip)) } catch (error) {
      const m = error.message || 'something went wrong'
      if (!state.closed) showStatus(/can't|couldn't/i.test(m) ? m : `Couldn't open this video: ${m}`)
      return
    }
    // Back was pressed while the source was being found: let the server drop it.
    if (state.closed) { if (key) api(`/api/jobs/${key}/close`, {}).catch(() => {}); return }
    if (!key) { await close(true); return } // nothing to play here after all (a pack: you choose the video next)
    open.key = key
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
    // Next to nothing arrived in 25 s (nobody connected, or one person sending nothing), or the torrent itself is
    // broken (no video in it, a bad file): the next source is tried by itself (three times at most) instead of
    // waiting on a dead one. A source you picked yourself is kept.
    const canSwitch = job && prepare && !stream?.picked && stream?.infoHash && skip.length < 3 && !state.firstFrame && !state.closed && !state.switching && !job.done
    if (job?.error && !canSwitch) showStatus(`Problem: ${job.error}`)
    if (canSwitch && (job.error || ((job.downloaded || 0) < 2e6 && (job.speed || 0) < 100e3 && performance.now() - state.opened > 25000))) {
      state.switching = true
      await close(true, true)
      openPlayer({ ...args, skip: [...skip, stream.infoHash] })
    }
  }, 2000))

  // How much of the torrent is on the PC so far (the icon by the volume; hover for speed and people connected).
  const dl = $('.dl-progress')
  // Counted in 1024s, like the sources list (26.18 GB there showed as 28.11 GB here).
  const mb = (n) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GB` : `${Math.round(n / 2 ** 20)} MB`)
  const showDownload = async () => {
    if (state.closed || !key) return
    const job = (await api('/api/jobs').catch(() => [])).find((j) => j.key === key)
    if (!job || !job.size) { dl.hidden = true; return }
    const got = job.done ? job.size : Math.min(job.downloaded || 0, job.size)
    const pct = Math.floor((got / job.size) * 100)
    dl.hidden = false
    dl.classList.toggle('full', pct >= 100)
    dl.querySelector('.dl-pct').textContent = `${pct}%`
    dl.querySelector('.dl-pop').innerHTML = pct >= 100
      ? `<b>All downloaded</b><span>${mb(job.size)}, the whole video is on your PC</span>`
      : `<b>${pct}% downloaded</b><span>${mb(got)} of ${mb(job.size)}</span><span>${((job.speed || 0) / 1e6).toFixed(1)} MB/s from ${job.peers || 0} ${job.peers === 1 ? 'person' : 'people'}</span>`
  }
  timers.push(setInterval(showDownload, 2000))
  showDownload()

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
  state.tracks = pickTracks(state.probe.subs, state.english)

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
    state.pending = wanted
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
            // Chromium clears on to the next keyframe, several seconds past what it's asked: closer than 10 s behind you,
            // that took the part being watched too, and the video froze for good (Severance S2E6, 2026-12-25). Only when
            // there's nearly nothing left to play is it cut closer; the check below moves you on if it took too much.
            const left = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) - video.currentTime : 0
            const keep = left < 3 ? 2 : 10
            if (video.currentTime - keep > behindFrom + 0.5) buffer.remove(0, Math.max(video.currentTime - keep, 0.1))
            else {
              if (tries === 0) state.ahead = Math.max(20, (state.ahead || AHEAD) - 15)
              await new Promise((resolve) => setTimeout(resolve, 1000))
              if (mine !== feed) return reader.cancel().catch(() => {})
            }
            await waitForBuffer()
          }
        }
        await waitForBuffer()
        if (first) {
          first = false
          // Always put the video where it should start: where you were, or the start of what's loaded if that's later.
          // (Skipping this when you were within 0.3 s of the loaded start left it at 0:00, outside what was loaded, and
          // it waited for ever: The Mandalorian from 51.11 s, 2026-11-14.)
          const loadedFrom = buffer.buffered.length ? buffer.buffered.start(0) : start
          video.currentTime = Math.max(wanted, loadedFrom)
          state.pending = null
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

  // Never stuck in a hole: when the video stands still at a spot that isn't loaded, but later video is, go on from there.
  let stoodAt = -1
  timers.push(setInterval(() => {
    const at = video.currentTime
    const still = at === stoodAt
    stoodAt = at
    if (!still || video.paused || state.closed || typeof state.pending === 'number') return
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.end(i) <= at) continue
      if (video.buffered.start(i) > at) video.currentTime = video.buffered.start(i) + 0.05
      return
    }
  }, 1000))

  video.addEventListener('playing', () => {
    if (!state.firstFrame) {
      state.firstFrame = true
      // On a TV with a different refresh rate, Kotatsu makes that screen main while this plays (see main-display.js),
      // only once the picture is actually going (not while it's still loading).
      if (!el.classList.contains('mini')) window.kotatsu?.watching?.(true)
      console.log(`playing after ${((performance.now() - state.opened) / 1000).toFixed(1)}s`)
      startWords()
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
    for (const slot of ['ja', 'en', 'forced']) {
      const n = state.tracks[slot]
      if (n === null || n === undefined || state.complete[slot]) continue
      const reply = await api(`/api/subs/${key}?track=${n}`).catch(() => null)
      if (!reply) continue
      if (reply.cues.length >= state.cues[slot].length) state.cues[slot] = reply.cues
      state.complete[slot] = reply.complete
    }
    // The guessed forced track has about as many lines as the full one over the same stretch: it's a normal English
    // track after all, so it isn't shown with subtitles off.
    if (state.tracks.guessedForced && typeof state.tracks.en === 'number' && state.cues.en.length >= 30) {
      const upTo = Math.min(state.cues.en.at(-1).start, state.cues.forced.at(-1)?.start ?? Infinity)
      const count = (list) => list.filter((c) => c.start <= upTo).length
      const full = count(state.cues.en)
      if (full >= 30) {
        if (count(state.cues.forced) > full * 0.6) {
          if (state.cues.forced.length > state.cues.en.length) {
            state.tracks.en = state.tracks.forced
            state.cues.en = state.cues.forced
            state.complete.en = state.complete.forced
          }
          state.tracks.forced = null
          state.cues.forced = []
        }
        state.tracks.guessedForced = false
      }
    }
    // The unlabelled track taken as English is really Japanese: it's the Japanese one.
    if (state.tracks.guessedEn && state.tracks.ja === null && looksJapanese(state.cues.en)) {
      state.tracks = { ...state.tracks, ja: state.tracks.en, en: null, guessedEn: false }
      state.cues.ja = state.cues.en
      state.complete.ja = state.complete.en
      state.cues.en = []
    }
    // No English inside the file (a Korean show with only Japanese subs, say): English from OpenSubtitles.
    // Every movie and show gets English, whatever its audio.
    if (state.tracks.en === null && !state.askedEnglish && !info.private && (info.type === 'movie' || info.type === 'series')) {
      state.askedEnglish = true
      const reply = await api(`/api/opensubs/${key}?lang=eng`).catch(() => null)
      if (reply?.cues?.length) {
        // Still being checked against the dialogue: none shown until then (unchecked ones can be many seconds out:
        // lines for Captain Phillips' Somali scenes landed on English talking, user saw it 2026-12-16).
        // Made for another copy and still being checked: held back until then (unchecked, they can be many seconds out:
        // lines for Captain Phillips' Somali scenes landed on English talking). Made for this very copy: shown at once.
        state.cues.en = reply.syncing && !reply.sameCopy ? [] : reply.cues
        state.complete.en = true
        state.tracks.en = 'opensubs'
        if (reply.syncing) syncLater('eng', reply.cues)
        sayLined(reply.lined)
      }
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
        state.cues.ja = reply.syncing && !reply.sameCopy ? [] : reply.cues
        state.complete.ja = true
        state.tracks.ja = 'opensubs'
        if (reply.syncing) syncLater('jpn', reply.cues)
        sayLined(reply.lined)
      }
    }
    // Japanese lines from elsewhere (Jimaku, Anki Card Miner, OpenSubtitles) are often timed for another release, a few
    // seconds out: they're lined up with this video's English lines once there are enough of both.
    // While streaming, the English lines arrive as the video is read, so it's done again as more of them come in
    // (the first minute alone, often just the opening song, isn't enough to go on).
    if (typeof state.tracks.ja === 'string' && state.cues.ja.length >= 20 && state.cues.en.length >= 20) {
      state.jaAsFound ||= state.cues.ja
      const had = state.alignedWith || 0
      if (state.cues.en.length >= had + 15 || (state.complete.en && state.cues.en.length !== had)) {
        state.alignedWith = state.cues.en.length
        state.cues.ja = alignCues(state.jaAsFound, state.cues.en)
        state.alignRuns = (state.alignRuns || 0) + 1
      }
    }
    // Kotatsu keeps a copy of the lines, so Anki Card Miner can save lines while streaming too.
    sendCues()
    $('.hover-zone').hidden = !(state.mode === 'hover' && state.cues.ja.length)
    fetchStyled()
  }

  // ----- Styled subtitles -----
  // When the English track is styled (.ass: most fansubs), JASSUB draws it as it was made: the fonts packed in the
  // video, colours, signs placed on screen, songs and karaoke. Its plain lines are still read as before, for Anki Card
  // Miner, lining up Japanese lines, and the Japanese-on-hover swap. Anything that goes wrong: the plain lines, as before.
  const styledTrack = () => {
    const n = state.tracks.en
    return typeof n === 'number' ? (state.probe?.subs || []).find((s) => s.n === n && /^(ass|ssa)$/.test(s.codec)) : null
  }
  async function fetchStyled() {
    if (styled.complete || styled.loading || state.closed || !styledTrack()) return
    if (!window.Worker || !('transferControlToOffscreen' in HTMLCanvasElement.prototype)) { styled.complete = true; return }
    styled.loading = true
    const n = state.tracks.en
    try {
      const [reply, fonts] = await Promise.all([
        api(`/api/styled-subs/${key}?track=${n}`),
        styled.fonts || api(`/api/sub-fonts/${key}`).then((r) => r.fonts || []).catch(() => []),
      ])
      styled.fonts = fonts
      if (state.closed || n !== state.tracks.en || !reply?.ass) return
      styled.complete = reply.complete
      if (reply.ass.length === styled.text.length) return
      styled.text = reply.ass
      if (!styled.sub) {
        const { default: JASSUB } = await import('./vendor/jassub/jassub.js')
        if (state.closed) return
        // queryFonts off: a font the video doesn't bring is drawn in JASSUB's own (no asking to read the PC's fonts).
        styled.sub = new JASSUB({ video, subContent: styled.text, fonts, timeOffset: -state.shift, queryFonts: false })
        await styled.sub.ready
        drawSubs()
      } else {
        // While streaming, more lines arrive as the video is read.
        await styled.sub.ready
        await styled.sub.renderer.setTrack(styled.text)
      }
    } catch (error) {
      console.warn('Styled subtitles: plain lines instead.', error)
      styled.complete = true
      styled.sub?.destroy().catch(() => {})
      styled.sub = null
      drawSubs()
    } finally {
      styled.loading = false
    }
  }
  fetchSubs()
  timers.push(setInterval(fetchSubs, 2500))

  // The lines with your timing applied, so a line saved to Anki Card Miner lines up with what you saw.
  function sendCues(force = false) {
    const counts = `${state.cues.ja.length}/${state.cues.en.length}/${state.shift}/${state.alignRuns || 0}/${state.complete.ja}`
    if (counts === state.sentCounts && !force) return
    state.sentCounts = counts
    const moved = (list) => (state.shift ? list.map((c) => ({ ...c, start: c.start + state.shift, end: c.end + state.shift })) : list)
    api(`/api/player-subs/${key}`, { ja: moved(state.cues.ja), en: moved(state.cues.en), whole: state.complete.ja }).then(() => {
      // Japanese only inside the video: its words can be counted once every line has been read.
      if (state.complete.ja && words && !words.has()) words.refresh()
    }).catch(() => {})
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
    // English audio with subtitles off still shows what's said in other languages.
    else if (state.mode === 'off' && state.english && state.cues.forced.length) lines = [['en', cueAt(state.cues.forced, t)]]
    // A styled English track is drawn by JASSUB instead of as a plain line.
    const styledShown = Boolean(styled.sub && styledTrack()) && state.mode !== 'off' && lines.some(([cls]) => cls === 'en')
    if (styledShown) lines = lines.filter(([cls]) => cls !== 'en')
    const canvas = styled.sub && el.querySelector('canvas.JASSUB')
    if (canvas && canvas.style.visibility !== (styledShown ? 'visible' : 'hidden')) canvas.style.visibility = styledShown ? 'visible' : 'hidden'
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

  // A word when downloaded subtitles were moved to fit, so you know they were checked.
  function sayLined(lined) {
    if (!lined || (!lined.delay && (lined.ratio || 1) === 1) || state.saidLined) return
    state.saidLined = true
    const parts = []
    if (lined.delay) parts.push(`${Math.abs(lined.delay).toFixed(1)} s ${lined.delay > 0 ? 'later' : 'earlier'}`)
    if ((lined.ratio || 1) !== 1) parts.push('speed matched')
    toast(`Subtitles lined up with the dialogue (${parts.join(', ')})`, 'good')
  }
  // Downloaded subtitles are lined up with the dialogue on Kotatsu's side (server/subsync.js). While that's still going
  // (a stream that hasn't downloaded enough yet) none show; the lined-up ones appear when ready. If it still can't tell
  // after 3 minutes, the lines as found show meanwhile (better than none), and are swapped if it settles later.
  function syncLater(lang, found) {
    const which = lang === 'eng' ? 'en' : 'ja'
    const since = performance.now()
    let fallback = false
    const use = (cues) => {
      state.cues[which] = cues
      if (which === 'ja') { state.jaAsFound = cues; state.alignedWith = 0 } // lined up with English again
    }
    const again = async () => {
      if (state.closed) return
      const reply = await api(`/api/opensubs/${key}${lang === 'eng' ? '?lang=eng' : ''}`).catch(() => null)
      if (state.closed) return
      if (reply?.cues?.length) found = reply.cues
      if (reply && !reply.syncing) {
        use(found)
        sayLined(reply.lined)
        return
      }
      if (!fallback && performance.now() - since > 180000) { fallback = true; use(found) }
      timers.push(setTimeout(again, 15000))
    }
    timers.push(setTimeout(again, 15000))
  }

  // ----- Skip opening / ending, and Next episode -----
  // The skip button shows during an opening or ending (times from AniSkip). Near the end (the ending, or the last 30 seconds)
  // the Next episode card appears. It never plays the next episode by itself: only Play now does (user asked, 2026-11-07).
  const skipBtn = $('.skip-btn')
  const card = $('.next-card')
  function drawSkip(t, d) {
    const part = (state.skips || []).find((s) => t >= s.start && t < s.end - 1)
    // Parts that follow straight on from each other (a recap and the opening, the ending and the preview) are skipped
    // together with one button.
    const run = part ? [part] : []
    let to = part ? part.end : 0
    for (let more = true; more && part;) {
      const following = (state.skips || []).find((s) => !run.includes(s) && s.end > to + 1 && s.start <= to + 5 && s.start >= part.start)
      if (following) { run.push(following); to = following.end } else more = false
    }
    const kinds = new Set(run.map((s) => s.type.replace('mixed-', '')))
    const label = !part ? '' : kinds.has('op') && kinds.has('recap') ? 'Skip opening and recap'
      : kinds.has('ed') && kinds.has('preview') ? 'Skip ending and preview' : SKIP_LABEL[part.type] || 'Skip'
    if (skipBtn.textContent !== label) skipBtn.textContent = label
    skipBtn.hidden = !part || (part.type === 'ed' && !card.hidden)
    skipBtn.dataset.to = part ? to : ''
    if (!next || !d) return
    const ending = (state.skips || []).find((s) => s.type === 'ed' || s.type === 'mixed-ed')
    // No known ending (shows have no AniSkip times): a show's credits often run a few minutes, so the card comes up
    // for the last 7% (about 4 minutes of an hour-long episode, 1.5 of a half-hour one), never less than 30 s.
    const from = ending && ending.start > d * 0.5 ? ending.start : d - Math.max(30, Math.min(240, d * 0.07))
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
  async function playNext(which = next) {
    if (!which || state.goingNext) return
    state.goingNext = true
    hideNext()
    await which.play()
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
  // Pressing a button also keeps the controls up. A press while they're hidden only brings them back: the bars
  // reappear under the pointer, so the click lands on neither the video nor the button. (Before, pressing Forward
  // 10 s a few times without moving the mouse hid the bar after 2.5 s, and the next press hit the video and paused it.)
  el.addEventListener('pointerdown', wake, true)
  wake()

  // The subtitle choices (the player's menu and the phone remote show the same): each says what you'll see, and ones
  // this video can't do are greyed out with the reason.
  function subChoices() {
    const has = (slot) => Boolean(state.cues[slot].length || state.tracks[slot] !== null)
    const en = has('en')
    const ja = has('ja')
    const none = 'None found for this video'
    return [
      { mode: 'hover', label: 'English', note: !en ? none : ja ? 'Japanese when you hover' : '', disabled: !en },
      { mode: 'ja', label: 'Japanese', note: !ja ? none : '', disabled: !ja },
      { mode: 'both', label: 'Japanese and English', note: !ja || !en ? (!ja ? 'No Japanese found for this video' : 'No English found for this video') : '', disabled: !ja || !en },
      { mode: 'off', label: 'Off', note: '', disabled: false },
    ]
  }
  function setSubMode(mode) {
    if (!subChoices().some((c) => c.mode === mode && !c.disabled)) return
    state.mode = mode
    localStorage.setItem(state.modeKey || 'subMode', state.mode)
    $('.hover-zone').hidden = !(state.mode === 'hover' && state.cues.ja.length)
    drawSubs()
  }
  function setShift(by) {
    state.shift = by === 'reset' ? 0 : Math.round((state.shift + Number(by)) * 10) / 10
    localStorage.setItem(`subShift:${info.videoId || key}`, String(state.shift))
    if (styled.sub) styled.sub.timeOffset = -state.shift
    drawSubs()
    sendCues(true)
  }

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
      const choices = subChoices().map((c) => [c.mode, c.label, c.note])
      const disabled = (mode) => subChoices().find((c) => c.mode === mode).disabled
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
      if (state.firstFrame) startWords()
      load(position())
    }
    if (b.dataset.mode) setSubMode(b.dataset.mode)
    if (b.dataset.shift) {
      // Timing: the menu stays open so it can be nudged a few times (and the player mustn't treat this as a click outside it).
      e.stopPropagation()
      setShift(b.dataset.shift)
      $('.menu').hidden = true
      showMenu('subs')
      return
    }
    $('.menu').hidden = true
  })

  async function saveLine() {
    if (document.documentElement.classList.contains('no-anki')) return
    const reply = await api('/api/save-line', { key, currentTime: position(), paused: video.paused, shift: state.shift }).catch((e) => ({ error: e.message }))
    if (reply.error) toast(reply.error, 'bad')
    // Anki Card Miner is closed: Kotatsu kept the line, and it's added when Anki Card Miner opens.
    else if (reply.waiting) toast(`Saved: ${reply.sentence} · added when Anki Card Miner opens`, 'good')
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
    else if (action === 'words') {
      const on = !el.classList.contains('words-open')
      setOpen('player', on)
      openWords(on)
    }
    else if (action === 'save') saveLine()
    else if (action === 'skip' && b.dataset.to) seek(Number(b.dataset.to))
    else if (action === 'next') playNext()
    else if (action === 'skip-filler') playNext(next?.skipFiller)
    else if (action === 'stay') { state.stayed = true; hideNext() }
    else if (action === 'mute') toggleMute()
    else if (action === 'mini') setMini(true)
    else if (action === 'expand') setMini(false)
  })
  // The mini player: the video carries on in a small window in the corner while you use the rest of Kotatsu.
  function setMini(on) {
    if (on) window.kotatsu.leaveFullscreen()
    if (state.firstFrame) window.kotatsu?.watching?.(!on)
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
      s: () => saveLine(), // the Save line button (Anki)
      n: () => playNext(), // the Next episode button (does nothing when there's no next episode)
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

  // (savedAt and saving are set up near the top, with feed: Back on the loading screen calls close() before this
  // point is reached, and using them before their line threw, so Back did nothing.)
  // at: the spot to save (closing passes it, since the video is gone by the time an earlier save has finished).
  function saveProgress(at) {
    saving = saving.then(() => saveNow(at), () => saveNow(at))
    return saving
  }
  async function saveNow(at) {
    const position = () => (at ?? currentPosition())
    if (!info.id || !state.probe?.duration || position() < 5) return
    // Paused (or handed over to the phone): nothing moved, so nothing is saved. Saving the same spot again would make
    // it the newest, and it would win over where the phone has got to since.
    if (Math.abs(position() - savedAt) < 1) return
    savedAt = position()
    const ending = (state.skips || []).find((s) => s.type === 'ed' || s.type === 'mixed-ed')
    const reply = await api('/api/progress', { ...info, position: position(), duration: state.probe.duration, credits: ending?.start, stream }).catch(() => null)
    if (reply?.synced?.status) toast(reply.synced.finished ? `AniList updated: episode ${reply.synced.progress} watched${reply.synced.status === 'COMPLETED' ? ' · Completed' : ''}` : `AniList updated: ${reply.synced.status === 'REPEATING' ? 'Rewatching' : 'Watching'}`, 'good')
    else if (reply?.synced?.error) toast(`Couldn't update AniList: ${reply.synced.error}`, 'bad')
  }
  timers.push(setInterval(saveProgress, 5000))

  // Smoothness check for the playback log: frames actually shown vs. the screen's refresh, every 10 s.
  const smooth = { frames: 0, ticks: 0, last: video.getVideoPlaybackQuality?.() || {}, at: performance.now() }
  const onFrame = () => { if (state.closed) return; smooth.frames++; video.requestVideoFrameCallback(onFrame) }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame)
  const onTick = () => { if (state.closed) return; smooth.ticks++; requestAnimationFrame(onTick) }
  requestAnimationFrame(onTick)
  timers.push(setInterval(() => {
    const now = performance.now(), secs = (now - smooth.at) / 1000
    const q = video.getVideoPlaybackQuality?.() || {}
    if (!video.paused && !el.classList.contains('mini')) {
      api('/api/player-stats', {
        shown: +(smooth.frames / secs).toFixed(1), refresh: +(smooth.ticks / secs).toFixed(1),
        dropped: (q.droppedVideoFrames || 0) - (smooth.last.droppedVideoFrames || 0),
        decoded: (q.totalVideoFrames || 0) - (smooth.last.totalVideoFrames || 0),
        video: `${video.videoWidth}x${video.videoHeight}`,
        screen: `${screen.width}x${screen.height}@${devicePixelRatio}x at ${screenX},${screenY}`,
        full: innerWidth >= screen.width,
      }).catch(() => {})
    }
    smooth.frames = 0; smooth.ticks = 0; smooth.last = q; smooth.at = now
  }, 10000))

  async function close(switching = false, carryOn = false) {
    if (state.closed) return
    state.closed = true
    words?.stop()
    window.removeEventListener('kotatsu-words', wordsSwitched)
    timers.forEach(clearInterval)
    clearTimeout(state.idleTimer)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('keydown', earlyEscape)
    // The player goes at once (Back never waits on a slow save); where you got to is saved behind it.
    const saved = saveProgress(state.probe ? currentPosition() : undefined)
    feed++
    controller?.abort()
    styled.sub?.destroy().catch(() => {})
    styled.sub = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    root.innerHTML = ''
    open = null
    if (!carryOn) {
      window.kotatsu.leaveFullscreen()
      window.kotatsu?.watching?.(false)
    }
    // Home is drawn again once the save has landed (so it shows the right episode), but never waits more than 8 s.
    await Promise.race([saved, new Promise((r) => setTimeout(r, 8000))])
    // Pages kept for Back (Home's Continue watching) were drawn before this save: a page opened while the video played
    // (the mini player) showed the last episode for up to 10 minutes after closing (user saw it, 2026-12-15).
    window.dispatchEvent(new Event('kotatsu-played'))
    const closed = key ? await api(`/api/jobs/${key}/close`, {}).catch(() => null) : null
    if (closed?.recycled) toast(`Moved ${closed.recycled} to the Recycle Bin`, 'good')
    if (!switching) onClose?.()
  }
  // What the phone remote uses (renderer/remote.js): the same actions as the player's own buttons.
  const remote = {
    name: info.name || '', sub: subtitle, art: info.background || info.poster || '',
    duration: () => state.probe?.duration || 0,
    setVolume, toggleMute,
    next: next ? { label: next.filler ? `${next.label} · Filler` : next.label, play: () => playNext() } : null,
    skip: () => (skipBtn.hidden || !skipBtn.dataset.to ? '' : skipBtn.textContent),
    doSkip: () => { if (!skipBtn.hidden && skipBtn.dataset.to) seek(Number(skipBtn.dataset.to)) },
    subs: () => (state.probe ? { mode: state.mode, shift: state.shift, choices: subChoices() } : null),
    setSubMode, setShift,
  }
  open = { close, state, video, key, info, seek, position, remote }
  window.kotatsuPlayer = open // for the phone's casting and remote, and development checks

  load(resumeAt > 30 ? resumeAt - 3 : 0)
}
