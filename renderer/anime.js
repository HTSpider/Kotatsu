// The Anime tab and anime pages: your AniList lists, the episodes on your PC, and everything else to stream or download.
import { api, esc, toast, clock, bg, hero, current, showSources, resumeCard, unfinished, continueRow, recommended, recommendedRow, discoverRows, discoverHtml, kindPills, pageKind, goingOfKind, kindRows, deleteButton } from './app.js'
import { openPlayer } from './player.js'
import { icons } from './icons.js'
import { closeDrawer } from './motion.js'
import { isPhone } from './phone.js'
import { episodeWords, picker } from './words.js'
import { fact, loadKnown, menu, setKnown, showWordsButton, titleBody, titleHero, wordsHere } from './titlepage.js'

const LISTS = [['CURRENT', 'Watching'], ['PLANNING', 'Planning'], ['COMPLETED', 'Completed'], ['PAUSED', 'Paused'], ['DROPPED', 'Dropped'], ['REPEATING', 'Rewatching']]
const FORMATS = { TV: 'TV', TV_SHORT: 'TV Short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music' }
const STATUS = { FINISHED: 'Finished', RELEASING: 'Airing', NOT_YET_RELEASED: 'Upcoming', CANCELLED: 'Cancelled', HIATUS: 'On hiatus' }
const score = (m) => (m.score ? (m.score / 10).toFixed(1) : '')

export function animeCard(m, { sub, pct, saved } = {}) {
  return `<a class="poster" href="#/anime/${m.id}">
    <div class="art" ${bg(m.poster)}>
      <div class="play"><span>${icons.play}</span></div>
      ${pct ? `<div class="bar"><i style="width:${Math.round(Math.min(pct, 1) * 100)}%"></i></div>` : ''}
      ${saved ? '<span class="tag saved">On your PC</span>' : ''}
      ${score(m) && !saved ? `<span class="score">${score(m)}</span>` : ''}
    </div>
    <span class="title" title="${esc(m.name)}">${esc(m.name)}</span>
    ${sub ? `<span class="sub">${esc(sub)}</span>` : ''}
  </a>`
}

const grid = (title, items, opts = () => ({}), count = false) => (items.length
  ? `<section class="section"><div class="section-head"><h2>${title}${count ? ` <span class="count">${items.length}</span>` : ''}</h2></div>
     <div class="posters">${items.map((m) => (opts(m).bin ? `<div class="removable">${animeCard(m, opts(m))}${deleteButton('anime', m)}</div>` : animeCard(m, opts(m)))).join('')}</div></section>`
  : '')

const progressText = (m) => `${m.list.progress}${m.episodes ? ` / ${m.episodes}` : ''} episode${(m.episodes || m.list.progress) === 1 ? '' : 's'}`

// ----- The Anime tab -----

// How many episodes of a show count as watched: AniList's count, unless Kotatsu's own place is the latest word
// (you're further on than AniList, or rewatching from earlier and AniList hasn't changed since). The anime page,
// Up next and the banner all go by this, so a rewatch shows the same episode everywhere.
export function seenCount(m, p, total = m.episodes || 0) {
  const had = m.list?.progress || 0
  const rewatchStart = m.list?.status === 'REPEATING' && total > 0 && had >= total ? 0 : had // set to Rewatching with the count left at every episode
  if (!p || !p.episode || (p.finished && total && p.episode >= total)) return rewatchStart
  const seen = Math.max(p.finished ? p.episode : p.episode - 1, 0)
  const listChanged = m.list?.updatedAt || m.list?.updated
  if (seen < had && listChanged && p.updated / 1000 < listChanged) return rewatchStart // AniList moved on since (watched elsewhere)
  return seen
}

// Shows on your AniList Watching list whose next episode is out, counted the same way as everywhere else.
export const waiting = (list, hidden = {}, progress = []) => (list || [])
  .filter((m) => m.list.status === 'CURRENT' || m.list.status === 'REPEATING')
  .map((m) => ({ ...m, list: { ...m.list, progress: seenCount(m, progress.find((p) => p.id === `al${m.id}`)) } }))
  .filter((m) => m.list.progress < (m.aired ?? m.episodes ?? Infinity)
    && hidden[m.id] !== m.list.progress + 1) // hidden with × until there's a later episode

export function upNextCard(m, disk = {}) {
  return `<div class="removable"><a class="resume" href="#" data-action="anime-next" data-id="${m.id}" data-episode="${m.list.progress + 1}" data-filler-show="${m.id}">
      <div class="shot" ${bg(m.background || m.poster)}>
        <span class="ep">${disk[m.id]?.includes(m.list.progress + 1) ? 'On your PC' : 'Stream'}</span>
        <div class="play"><span>${icons.play}</span></div>
        <div class="bar"><i style="width:${m.episodes ? Math.round((m.list.progress / m.episodes) * 100) : 0}%"></i></div></div>
      <span class="name">${esc(m.name)}</span>
      <div class="line"><b>Episode ${m.list.progress + 1}${m.episodes ? ` <span>/ ${m.episodes}</span>` : ''}</b><small>${m.duration ? `${m.duration}m` : ''}</small></div>
    </a><button class="forget" data-action="hide-next" data-id="${m.id}" data-episode="${m.list.progress + 1}" data-name="${esc(m.name)}" aria-label="Hide ${esc(m.name)} until the next episode" title="Hide until the next episode">${icons.close}</button></div>`
}

export async function animePage(params) {
  // A pill picked (TV series, Movies...): the same page with that kind only, and its own Popular and genre rows.
  const kind = pageKind('anime', params)
  const fits = kind ? kind.fits : () => true
  const [data, progress, forYou, discover, rows] = await Promise.all([api('/api/anime/home'), api('/api/progress').catch(() => []), recommended(['anime']), discoverRows('anime', kind), kind ? kindRows('anime', kind) : null])
  // What you've watched most recently in Kotatsu (the same row as Home's, anime only).
  const going = await goingOfKind('anime', kind, unfinished(progress).filter((p) => p.type === 'anime'), [...(data.list || []), ...data.library, ...data.trending, ...(data.season || [])])
  const disk = data.onDisk
  const list = (data.list || []).filter(fits)
  // Your list opens on Reading / Watching, or the first tab with something in it (a kind may have nothing there).
  const listName = params.get('list') || (list.some((m) => m.list.status === 'CURRENT' || m.list.status === 'REPEATING') ? 'CURRENT' : list[0]?.list.status || 'CURRENT')
  // Shows you're watching where the next episode is out.
  const upNext = waiting(list, data.hiddenNext, progress).filter((m) => !going.some((p) => p.id === `al${m.id}`))
  // Opening the Anime tab counts as seeing the new-episode dot.
  api('/api/news/seen', {}).then(() => { const dot = document.getElementById('anime-dot'); if (dot) dot.hidden = true }).catch(() => {})
  const slides = (upNext.length ? upNext : rows ? rows.popular : data.trending).filter((m) => m.background).slice(0, 5).map((m) => (upNext.length
    ? {
        over: 'Continue watching', title: m.name, background: m.background,
        chips: [`Episode ${m.list.progress + 1}`, m.episodes ? `${m.list.progress} of ${m.episodes} watched` : `${m.list.progress} watched`],
        button: `<button class="btn primary" data-action="anime-next" data-id="${m.id}" data-episode="${m.list.progress + 1}">${icons.play}Play episode ${m.list.progress + 1}</button>`,
      }
    : {
        over: 'Popular', title: m.name, background: m.background, score: score(m),
        chips: [FORMATS[m.format] || m.format, m.year, ...m.genres.slice(0, 2)].filter(Boolean),
        button: `<a class="btn primary" href="#/anime/${m.id}">${icons.play}Watch</a>`,
      }))
  let html = hero(slides.length ? slides : [{ over: 'Anime', title: 'Anime' }])
  html += `<div class="content">${kindPills('anime', params)}`
  if (!data.account.loggedIn) {
    html += `<div class="setting"><div class="label"><b>Log in with AniList to see your lists and keep your progress in sync</b></div>
      <a class="btn small primary" href="#/settings">Log in</a></div>`
  }
  html += continueRow(going)
  // AniList shows with a new episode waiting (the same Up next row as Home's).
  if (upNext.length) html += `<section class="section"><div class="section-head"><h2>Up next</h2></div><div class="resume-row">${upNext.slice(0, 8).map((m) => upNextCard(m, disk)).join('')}</div></section>`
  if (list.length) {
    // Rereading / rewatching counts as reading / watching: one tab for both (AniList keeps them apart).
    const tabOf = (status) => (status === 'REPEATING' ? 'CURRENT' : status)
    const tabNow = tabOf(listName)
    const TABS = LISTS.filter(([s]) => s !== 'REPEATING')
    const counts = Object.fromEntries(TABS.map(([s]) => [s, list.filter((m) => tabOf(m.list.status) === s).length]))
    const shown = list.filter((m) => tabOf(m.list.status) === tabNow)
    html += `<section class="section list-section"><div class="section-head"><h2>Your list</h2></div>
      <div class="seasons" role="tablist">${TABS.filter(([s]) => counts[s] || s === 'CURRENT').map(([s, label]) => `<a role="tab" aria-selected="${s === tabNow}" class="pill ${s === tabNow ? 'on' : ''}" href="${kind ? kind.hash({ list: s }) : `#/anime?list=${s}`}">${label} <small>${counts[s]}</small></a>`).join('')}</div>
      ${shown.length ? `<div class="posters">${shown.map((m) => animeCard(m, { sub: progressText(m), pct: m.episodes ? m.list.progress / m.episodes : 0, saved: Boolean(disk[m.id]) })).join('')}</div>` : '<p class="empty">Nothing here.</p>'}
    </section>`
  }
  html += grid('On your PC', data.library.filter(fits), (m) => ({ sub: `${disk[m.id].length} episode${disk[m.id].length === 1 ? '' : 's'}`, saved: true, bin: true }), true)
  html += recommendedRow(`Recommended ${kind ? kind.noun : 'anime'}`, forYou.anime.filter(fits))
  html += discoverHtml('anime', discover, 'top')
  if (rows) return html + rows.top + rows.genres + '</div>'
  // This season's shows, then everything else popular this week: one show is never in both rows (side by side they
  // looked like the same row twice).
  const inSeason = new Set((data.season || []).map((m) => m.id))
  html += grid('New this season', data.season, (m) => ({ sub: [FORMATS[m.format], m.year].filter(Boolean).join(' · '), saved: Boolean(disk[m.id]) }))
  html += grid('More popular anime', (data.trending || []).filter((m) => !inSeason.has(m.id)), (m) => ({ sub: [FORMATS[m.format], m.year].filter(Boolean).join(' · '), saved: Boolean(disk[m.id]) }))
  html += discoverHtml('anime', discover, 'genres')
  return html + '</div>'
}

// ----- One anime -----

export async function animeTitle(params, [id]) {
  const [m, progress, settings] = await Promise.all([api(`/api/anime/${id}`), api('/api/progress'), api('/api/settings').catch(() => null)])
  current.anime = m
  current.animeProgress = progress.find((p) => p.id === `al${id}`) || null
  const watched = watchedCount(m)
  // Play carries on from where you are in Kotatsu (on a rewatch, the episode you're rewatching), else after the last
  // episode AniList has; a show you've watched all of starts again from episode 1.
  const mine = ownPlace(m)
  const next = mine && !mine.finished ? mine.episode : watched >= m.episodeList.length ? 1 : watched + 1
  current.animeNext = { id: m.id, episode: next }
  // Head start for the next episode (unless it's on your PC): meets the people sharing it, downloads nothing.
  if (m.kitsu && m.episodeList.length) {
    const saved = current.animeProgress
    const ep = saved && !saved.finished ? saved.episode : next
    api('/api/warm', saved?.episode === ep && saved.stream ? { stream: saved.stream } : { anilistId: m.id, episode: ep }).catch(() => {})
  }
  const dub = wantsDub(m.id)
  const seg = (name, list) => `<div class="seasons" role="group" aria-label="${name}">${list}</div>`
  const planning = m.list?.status === 'PLANNING'
  const extras = [
    m.loggedIn && !['CURRENT', 'REPEATING'].includes(m.list?.status) ? `<button data-action="anime-watching" data-id="${m.id}" data-status="${m.list?.status === 'COMPLETED' ? 'REPEATING' : 'CURRENT'}">${m.list?.status === 'COMPLETED' ? 'Start rewatching' : 'Add to Watching'}</button>` : '',
    /^[\w-]{11}$/.test(m.trailer || '') ? `<button data-action="trailer" data-id="${m.trailer}">Watch the trailer</button>` : '',
  ].join('')
  const names = [m.english !== m.name && m.english, m.native].filter(Boolean)
  const head = titleHero({
    name: m.name, poster: m.poster, background: m.background, description: m.description,
    meta: [score(m) && fact(`★ ${score(m)}`), fact([m.season && m.season[0] + m.season.slice(1).toLowerCase(), m.year].filter(Boolean).join(' ')), fact(STATUS[m.status]),
      m.format !== 'TV' && fact(FORMATS[m.format] || m.format), m.episodes && fact(`${m.episodes} episode${m.episodes === 1 ? '' : 's'}`), fact(m.genres.slice(0, 3).join(', ')), '<span id="jp-chip" hidden></span>'],
    about: `${names.length ? `<div class="people">${names.map((n) => `<span ${n === m.native ? 'lang="ja"' : ''}>${esc(n)}</span>`).join('')}</div>` : ''}${m.studios.length ? `<div class="people">Studio ${esc(m.studios.join(', '))}</div>` : ''}`,
    actions: `${m.episodeList.length ? `<button class="btn primary" data-action="anime-play" data-episode="${next}">${icons.play}${watched ? `Play episode ${next}` : 'Play'}</button>` : ''}
      ${m.episodeList.length && m.kitsu ? `<button class="btn" data-action="anime-download-panel">${icons.download}Download</button>` : ''}
      ${m.loggedIn && (!m.list || planning) ? `<button class="btn plan-btn" data-action="anilist-plan" data-id="${m.id}" data-name="${esc(m.name)}" aria-pressed="${planning}">${icons.plan}<span>${planning ? 'In Planning' : 'Plan'}</span></button>` : ''}
      ${menu('More', extras, 'btn icon', 'title-more')}`,
    side: m.kitsu ? seg('Audio', [['ja', '日本語', 'Japanese audio'], ['en', 'English', 'English audio']].map(([l, t, n]) => `<button class="${(l === 'en') === dub ? 'on' : ''}" lang="${l}" data-action="anime-audio" data-audio="${l}" aria-label="${n}" aria-pressed="${(l === 'en') === dub}">${t}</button>`).join('')) : '',
  })
  let html = ''
  if (!m.kitsu && m.episodeList.length) html += '<p class="empty">No sources can be found for this one; only episodes on your PC will play.</p>'
  html += m.episodeList.length
    ? `<section class="section" id="episode-section">${episodeSection(m, watched)}</section>`
    : '<p class="empty">No episodes out yet.</p>'
  setTimeout(() => markJapanese(m), 0)
  setTimeout(() => markFiller(m), 0)
  setTimeout(() => showWords(), 0)
  if (m.related.length) {
    html += `<section class="section"><div class="section-head"><h2>Related</h2></div><div class="posters">${m.related.map((r) => animeCard(r, { sub: r.relation.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) })).join('')}</div></section>`
  }
  const words = m.episodeList.length && !isPhone ? wordsHere(settings) : null
  if (words) loadKnown(m.id)
  const step = (by, name) => `<button class="pbtn" data-action="words-step" data-by="${by}" aria-label="${name}">${icons.back}</button>`
  return head + titleBody(html, words, `<div class="stepper">${step(-1, 'The episode before')}<select id="words-part" data-change="words-episode" aria-label="Episode"></select>${step(1, 'The episode after')}</div>`)
}

// Where you are in this show in Kotatsu itself, when that's the latest word (see seenCount). null when AniList is the
// one to follow.
function ownPlace(m) {
  const p = current.animeProgress?.id === `al${m.id}` ? current.animeProgress : null
  if (!p || !p.episode) return null
  const seen = seenCount(m, p, m.episodeList.length)
  const mine = Math.max(p.finished ? p.episode : p.episode - 1, 0)
  return seen === mine && !(p.finished && p.episode >= m.episodeList.length) ? { episode: p.episode, finished: p.finished, seen } : null
}
const watchedCount = (m) => seenCount(m, current.animeProgress?.id === `al${m.id}` ? current.animeProgress : null, m.episodeList.length)

// Long anime (more than 26 episodes) get small numbered tiles in tabs of 100, like manga chapters, so there's
// no scrolling through big cards. Short ones keep the cards with pictures.
const EP_RANGE = 100
const pickedEpisodes = new Map()
function episodeSection(m, watched) {
  const list = m.episodeList
  const head = `<div class="section-head"><h2>Episodes</h2><span class="muted">${watched ? `${watched} of ${Math.max(m.episodes || 0, list.length)} watched` : list.length > 26 ? list.length : ''}</span>${showWordsButton}</div>`
  if (list.length <= 26) return head + `<div class="eps">${list.map((e) => animeEpisodeCard(m, e, watched)).join('')}</div>`
  const p = current.animeProgress
  // The episode you're up to (on a rewatch, the one you're rewatching), so its tab of 100 is the one open.
  const nextEp = current.animeNext?.id === m.id ? current.animeNext.episode : list.find((e) => e.episode > watched)?.episode
  const bucket = (n) => Math.floor((n - 1) / EP_RANGE)
  const buckets = [...new Set(list.map((e) => bucket(e.episode)))]
  const at = pickedEpisodes.has(m.id) && buckets.includes(pickedEpisodes.get(m.id)) ? pickedEpisodes.get(m.id) : bucket(nextEp ?? list[list.length - 1].episode)
  const tabs = buckets.length > 1 ? `<div class="seasons chapter-ranges" role="tablist">${buckets.map((i) => {
    const part = list.filter((e) => bucket(e.episode) === i)
    return `<button role="tab" aria-selected="${i === at}" class="${i === at ? 'on' : ''}" data-action="episode-range" data-range="${i}">${part[0].episode}–${part[part.length - 1].episode}</button>`
  }).join('')}</div>` : ''
  const tiles = list.filter((e) => bucket(e.episode) === at).map((e) => {
    const seen = e.episode <= watched
    const local = m.onDisk.includes(e.episode)
    const partway = p && p.episode === e.episode && !p.finished && p.position > 30
    return `<button class="ch-tile ${seen ? 'seen' : ''} ${e.episode === nextEp ? 'next' : ''}" data-action="anime-play" data-episode="${e.episode}"
      title="Episode ${e.episode}${e.name ? ` · ${esc(e.name)}` : ''}${seen ? ' · Watched' : ''}${local ? ' · On your PC' : ''}"><b>${e.episode}</b>${local ? '<i class="on-pc" aria-hidden="true"></i>' : ''}${partway ? `<i class="part" style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i>` : ''}</button>`
  }).join('')
  return head + tabs + `<div class="chapter-grid">${tiles}</div>`
}

export function showEpisodeRange(i) {
  const m = current.anime
  pickedEpisodes.set(m.id, Number(i))
  const box = document.getElementById('episode-section')
  if (box) box.innerHTML = episodeSection(m, watchedCount(m))
  markFiller(m)
}

// Episodes that are all filler (not from the manga or story): a small "Filler" on them.
async function markFiller(m) {
  const is = await fillerOf(m.id)
  if (current.anime?.id !== m.id) return
  // The Filler switch in the … menu, only for shows that have filler: Skip leaves filler out of Next episode and Home.
  const more = document.getElementById('title-more')
  if (is.size && more && !more.querySelector('.filler-pick')) {
    const skip = skipsFiller(m.id)
    more.hidden = false
    more.querySelector('.pop').insertAdjacentHTML('beforeend', `<div class="pop-row filler-pick"><span>Filler</span><div class="seasons" role="group" aria-label="Filler"><button class="${skip ? '' : 'on'}" data-action="anime-filler" data-filler="watch" aria-pressed="${!skip}">Watch</button><button class="${skip ? 'on' : ''}" data-action="anime-filler" data-filler="skip" aria-pressed="${skip}">Skip</button></div></div>`)
  }
  for (const el of document.querySelectorAll('#episode-section [data-episode]')) {
    const tile = el.closest('.ch-tile, .ep')
    if (!tile || !is.has(Number(el.dataset.episode)) || tile.querySelector('.filler')) continue
    ;(tile.querySelector('.ep-meta') || tile).insertAdjacentHTML('beforeend', '<i class="filler">Filler</i>')
    if (tile.title) tile.title += ' · Filler'
  }
}

// Which episodes have Japanese subtitles (from Jimaku): said with the facts at the top.
async function markJapanese(m) {
  const chip = document.getElementById('jp-chip')
  if (!chip) return
  // With English audio the Japanese subtitles chip doesn't matter, so it's hidden (the Audio switch shows it again).
  document.getElementById('page').classList.toggle('english-audio', wantsDub(m.id))
  const r = current.jpSubs?.id === m.id ? current.jpSubs : { id: m.id, ...(await api(`/api/anime/${m.id}/japanese`).catch(() => ({}))) }
  current.jpSubs = r
  if (current.anime?.id !== m.id || !document.getElementById('jp-chip')) return
  if (r.needsKey) {
    chip.innerHTML = '<button data-action="settings-go" data-group="accounts" data-svc="jimaku">Japanese subtitles: add a Jimaku key</button>'
  } else if (r.problem) {
    chip.textContent = 'Japanese subtitles: Jimaku didn\'t answer'
  } else {
    const n = r.episodes?.length || 0
    chip.textContent = !n ? 'No Japanese subtitles' : n >= m.episodeList.length ? 'Japanese subtitles' : `Japanese subtitles on ${n} of ${m.episodeList.length}`
  }
  chip.hidden = false
}

// How many words you know of one episode, and its new ones (renderer/words.js): the one Play starts, or the one you pick. Only with Japanese audio, like
// the chip above, and not on a phone: Anki Card Miner is on the PC.
let pageWords = null
const leaveWords = () => { pageWords?.stop(); pageWords = null }
window.addEventListener('hashchange', () => { pickedWords = null; leaveWords() })
let pickedWords = null // the episode picked on this page
export function pickWords(episode) {
  pickedWords = Number(episode)
  showWords()
}
export function showWords() {
  leaveWords()
  const m = current.anime
  const box = document.getElementById('episode-words')
  if (!box || isPhone || !m?.episodeList.length || current.animeNext?.id !== m.id) return
  box.hidden = true
  box.innerHTML = ''
  box.closest('.t-body').classList.toggle('no-words', wantsDub(m.id))
  if (wantsDub(m.id)) return
  const episode = pickedWords ?? current.animeNext.episode
  const all = m.episodeList.map((e) => e.episode)
  const at = all.indexOf(episode)
  for (const b of document.querySelectorAll('[data-action="words-step"]')) b.disabled = all[at + Number(b.dataset.by)] === undefined
  const pick = picker(document.getElementById('words-part'), m.id, [{ parts: all.map((n) => ({ part: n, text: `Episode ${n}` })) }], episode)
  const left = new AbortController()
  const words = episodeWords(box, { id: m.id, episode, title: m.originalName || m.name, big: true, onCount: (count) => setKnown(m.id, episode, count), onChange: (there) => { if (there) countRest(m, episode, pick, left.signal) } })
  pageWords = { stop: () => { left.abort(); words.stop() } }
}
export function stepWords(by) {
  const all = current.anime.episodeList.map((e) => e.episode)
  const to = all[all.indexOf(pickedWords ?? current.animeNext.episode) + Number(by)]
  if (to !== undefined) pickWords(to)
}

// The other episodes with Japanese subtitles that haven't been counted yet, for the picker: quietly, one at a time with a
// rest between, from the one shown onwards. Not while a video is open, and 24 at most each time the page is opened. The
// first one that can't be counted because Anki Card Miner, Anki or Jimaku doesn't answer ends it.
const REST = 24
async function countRest(m, episode, pick, left) {
  if (pick.counting) return
  pick.counting = true
  await pick.ready
  const japanese = new Set((current.jpSubs?.id === m.id ? current.jpSubs : await api(`/api/anime/${m.id}/japanese`).catch(() => ({}))).episodes || [])
  const all = m.episodeList.map((e) => e.episode).filter((n) => n !== episode && japanese.has(n) && !pick.has(n))
  for (const n of [...all.filter((x) => x > episode), ...all.filter((x) => x < episode)].slice(0, REST)) {
    do await new Promise((resolve) => setTimeout(resolve, 3000)); while (!left.aborted && (document.hidden || document.querySelector('.player')))
    if (left.aborted) return
    const reply = await api(`/api/words/${m.id}/${n}/fresh`, undefined, { wait: 120000, until: left }).catch(() => null)
    if (left.aborted || !reply || ['closed', 'anki', 'old', 'site', 'error'].includes(reply.unavailable)) return
    if (reply.count) {
      const count = { total: reply.count.total, known: reply.count.known }
      pick.set(n, count)
      setKnown(m.id, n, count)
    }
  }
}

// One episode: press the picture to play it; its … has the rest. The next one to watch has a ring round it.
function animeEpisodeCard(m, e, watched) {
  const p = current.animeProgress
  const local = m.onDisk.includes(e.episode)
  const seen = e.episode <= watched
  const next = e.episode === current.animeNext?.episode
  const watching = p && p.episode === e.episode && !p.finished && p.position > 30
  const named = e.name && e.name !== `Episode ${e.episode}`
  const inside = `${e.overview ? `<p>${esc(e.overview)}</p>` : ''}
    ${local ? `<button data-action="anime-reveal" data-episode="${e.episode}">Show the file</button>` : `<button data-action="anime-download" data-episode="${e.episode}">Download</button>`}
    <button data-action="anime-sources" data-episode="${e.episode}">Choose a source</button>
    <button class="to-words" data-action="words-pick" data-episode="${e.episode}">See its words</button>`
  return `<div class="ep ${seen ? 'seen' : ''} ${next ? 'next' : ''}">
    <button class="shot" ${bg(e.thumbnail || m.background)} data-action="anime-play" data-episode="${e.episode}" aria-label="Play episode ${e.episode}${named ? `, ${esc(e.name)}` : ''}">
      <i class="go">${icons.play}</i>${watching ? `<i class="bar"><i style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i></i>` : ''}</button>
    <div class="ep-line"><div class="ep-text"><b title="${esc(e.japanese || '')}">${named ? `${e.episode}. ${esc(e.name)}` : `Episode ${e.episode}`}</b>
      <div class="ep-meta"><span>${watching ? `At ${clock(p.position)}` : seen ? `${icons.check}Watched` : next ? 'Next' : e.runtime ? `${e.runtime} min` : ''}</span>${local ? '<span>On your PC</span>' : ''}<span class="known" data-known="${e.episode}"></span></div></div>
      ${menu(`More for episode ${e.episode}`, inside, 'pbtn')}</div>
  </div>`
}

// ----- Playing and downloading -----

// Japanese or English audio for a show: you choose on its page; Japanese unless you picked English.
export const wantsDub = (id) => { try { return localStorage.getItem(`audio:${id}`) === 'en' } catch { return false } }
const audioQuery = (id) => (wantsDub(id) ? '&audio=en' : '')

function describe(m, episode) {
  const e = m.episodeList.find((x) => x.episode === Number(episode)) || { name: '' }
  return {
    id: `al${m.id}`, type: 'anime', kind: 'anime', anilistId: m.id, name: m.originalName || m.name, english: m.english || '', poster: m.poster, background: m.background || m.poster,
    logo: null, country: 'Japan', dub: wantsDub(m.id), episodes: m.episodes, mal: m.mal, videoId: `al${m.id}:${episode}`, season: null, episode: Number(episode), episodeName: e.name,
  }
}

// The episode after this one, for the player's Next episode (only if it has aired).
// Filler episodes per show (from animefillerlist.com, via the server's saved copy). Asked once per show per run.
const fillerSets = new Map()
export function fillerOf(id) {
  id = Number(id)
  if (!fillerSets.has(id)) {
    fillerSets.set(id, api(`/api/anime/${id}/filler`).then((r) => new Set(r?.episodes || []))
      .catch(() => { fillerSets.delete(id); return new Set() }))
  }
  return fillerSets.get(id)
}
// The list if it's here within a moment, so Play never waits on animefillerlist.
const fillerSoon = (id) => Promise.race([fillerOf(id), new Promise((ok) => setTimeout(() => ok(new Set()), 1500))])
export const skipsFiller = (id) => { try { return localStorage.getItem(`filler:${id}`) === 'skip' } catch { return false } }
// The first episode from n on that isn't filler (n itself when it isn't).
const pastFiller = (n, filler) => { while (filler.has(n)) n++; return n }
// The episode to play from Home: with Skip on for the show, filler is passed over.
export async function homeEpisode(id, episode) {
  episode = Number(episode)
  return skipsFiller(id) ? pastFiller(episode, await fillerSoon(id)) : episode
}

function nextOf(m, episode, filler = new Set()) {
  const has = (n) => m.episodeList.some((e) => e.episode === n) && (m.aired == null || n <= m.aired)
  const after = Number(episode) + 1
  const skip = skipsFiller(m.id)
  const n = skip ? pastFiller(after, filler) : after
  if (!has(n)) return null
  const out = { label: `Episode ${n}`, play: () => playAnime(m.id, n), filler: filler.has(n) }
  // The next one is filler: Skip filler plays the first one after it that isn't.
  const real = pastFiller(n, filler)
  if (out.filler && has(real)) out.skipFiller = { label: `Episode ${real}`, play: () => playAnime(m.id, real) }
  return out
}

async function load(id) {
  if (current.anime?.id !== Number(id)) {
    current.anime = await api(`/api/anime/${id}`)
    current.animeProgress = (await api('/api/progress')).find((p) => p.id === `al${id}`) || null
  }
  return current.anime
}

export async function playAnime(id, episode, mode = 'stream', chosen = null) {
  const m = await load(id)
  // The latest progress (the episode just watched may have finished since this show's page was opened).
  current.animeProgress = (await api('/api/progress').catch(() => null))?.find((p) => p.id === `al${m.id}`) || current.animeProgress
  const info = describe(m, episode)
  const filler = await fillerSoon(m.id)
  const saved = current.animeProgress
  const resumeAt = saved?.videoId === info.videoId && !saved.finished ? saved.position : 0
  // Episodes on your PC play from there (and can be mined), unless you picked a source. Asked fresh every time, so
  // Next episode (also from the phone remote) finds episodes downloaded after this page opened; streams otherwise.
  const opened = mode === 'stream' && !chosen ? await api('/api/anime/open-local', { meta: info }).catch(() => null) : null
  if (opened) {
    const { key, url, pcKey } = opened // url: your PC's copy, when the phone plays it over Wi-Fi
    return openPlayer({ key, url, pcKey, info, stream: null, resumeAt, next: nextOf(m, episode, filler), onClose: () => window.dispatchEvent(new HashChangeEvent('hashchange')) })
  }
  let stream = chosen ? { ...chosen, picked: true } : null // picked yourself: Resume keeps it even if it looks bad
  // Carrying on with the source it started on, unless you've since switched this show to English audio.
  const dubbed = (s) => /\bdub(bed|s)?\b|english[ ._-]?(audio|dub)|\beng[ ._-]?dub|dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b/i.test(`${s.release || ''} ${s.filename || ''}`)
  // Picking a source yourself sets the show's audio, the same as the Audio switch on its page: an English dub means
  // English from now on, a Japanese-only one means Japanese (one with both languages leaves it as it was).
  if (chosen && mode === 'stream') {
    const text = `${chosen.release || ''} ${chosen.filename || ''}`
    const both = /dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b/i.test(text)
    const choice = both ? null : dubbed(chosen) ? 'en' : 'ja'
    if (choice) {
      try { localStorage.setItem(`audio:${m.id}`, choice) } catch { /* private window */ }
      info.dub = choice === 'en'
    }
  }
  // Finding the source and starting it. Play runs this inside the player, so its loading screen shows straight away.
  const prepare = async (skip = []) => {
    if (skip.length) stream = null // the player gave up on that one (nobody connected)
    if (!stream && !skip.length && mode === 'stream' && saved?.videoId === info.videoId && saved.stream && (!info.dub || dubbed(saved.stream))) stream = saved.stream
    if (!stream) {
      const { streams, best } = await api(`/api/anime/streams?id=${m.id}&episode=${info.episode}${audioQuery(m.id)}`)
      if (!best) throw new Error("Couldn't find any sources for this episode.")
      // Keep the same format as the last episode: the next one from the same release (a pack with every episode),
      // as long as it has the audio this show is set to.
      const samePack = !skip.length && saved?.stream && streams.find((s) => s.infoHash === saved.stream.infoHash && (!info.dub || dubbed(s)))
      stream = samePack || (best && !skip.includes(best.infoHash) ? best : streams.find((s) => !skip.includes(s.infoHash) && s.seeders >= 5))
      if (!stream) throw new Error("Couldn't find any sources for this episode.")
    }
    // Watching an English dub (however it was started) sets the show to English from now on, so the next episode,
    // Continue watching and Up next all stay English. (Japanese is already what a show starts on.)
    if (mode === 'stream' && !info.dub && dubbed(stream) && !/dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b/i.test(`${stream.release || ''} ${stream.filename || ''}`)) {
      try { localStorage.setItem(`audio:${m.id}`, 'en') } catch { /* private window */ }
      info.dub = true
    }
    const { key } = await api('/api/open', { ...stream, title: m.name, kind: 'anime', mode, meta: info })
    return { key, stream }
  }
  if (mode === 'download') { await prepare(); return toast(`Downloading ${m.name} episode ${info.episode}`, 'good') }
  openPlayer({ prepare, info, resumeAt, next: nextOf(m, episode, filler), otherSource: () => animeSources(m.id, Number(episode)), onClose: () => window.dispatchEvent(new HashChangeEvent('hashchange')) })
}

export function animeSources(id, episode) {
  const m = current.anime
  const e = m.episodeList.find((x) => x.episode === Number(episode)) || { name: '' }
  showSources({
    name: m.name, sub: `Episode ${episode}${e.name ? ` - ${e.name}` : ''}`, poster: m.poster, background: m.background || m.poster,
    load: () => api(`/api/anime/streams?id=${m.id}&episode=${episode}${audioQuery(m.id)}`),
    start: (stream, mode) => playAnime(m.id, episode, mode, stream),
  })
}

export async function setStatus(status) {
  const m = current.anime
  if (!status) return toast('To take it off your list, use AniList itself.', 'bad')
  // A rewatch starts counting again from the first episode.
  await api(`/api/anime/${m.id}/list`, { status, progress: status === 'REPEATING' ? 0 : m.list?.progress || 0 })
  toast(`Saved to your AniList: ${LISTS.find(([s]) => s === status)[1]}`, 'good')
}

// Resuming from Home or a "carry on" card.
export async function resumeAnime(p) {
  await playAnime(p.anilistId || p.id.slice(2), p.episode)
}

export { resumeCard }

// ----- The Download panel, like Seanime's: the whole season from one pack, or single episodes -----

const qualityOf = (s) => (/4k|2160/i.test(s.quality) ? '4K' : /1080/.test(s.quality) ? '1080p' : /720/.test(s.quality) ? '720p' : s.quality.split(/[\s|]/)[0] || '?')

function packRow(s, n, best) {
  return `<div class="stream ${best ? 'best' : ''}">
    <button class="go" data-action="season-pack" data-n="${n}" title="Download the whole season from this pack">
      <div class="q"><b>${esc(qualityOf(s))}</b>${best ? '<i>BEST</i>' : ''}</div>
      <div class="what">
        <span class="rel">${esc(s.release)}</span>
        <div class="meta"><span class="seeds ${s.seeders < 10 ? 'low' : ''}">${s.seeders} seeders</span>${s.size ? `<span>${esc(s.size)} per episode</span>` : ''}${s.source ? `<span>${esc(s.source)}</span>` : ''}${s.flags ? `<span>${esc(s.flags)}</span>` : ''}</div>
        ${s.tags.length ? `<div class="tags">${s.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    </button>
    <button class="dl" data-action="season-pack" data-n="${n}" title="Download the whole season from this pack" aria-label="Download">${icons.download}</button>
  </div>`
}

export async function downloadPanel() {
  const m = current.anime
  closeDrawer()
  const missing = m.episodeList.filter((e) => !m.onDisk.includes(e.episode))
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Download">
      <div class="drawer-head" ${bg(m.background || m.poster)}>
        <div class="art" ${bg(m.poster)}></div>
        <div><b>${esc(m.name)}</b><span>${missing.length ? `${missing.length} of ${m.episodeList.length} episodes not on your PC` : 'Every episode is on your PC'}</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-filters">
        <button class="on" data-action="download-tab" data-tab="season">Whole season</button>
        <button data-action="download-tab" data-tab="next">Next episode</button>
        <button data-action="download-tab" data-tab="episodes">One episode</button>
      </div>
      <div class="drawer-list" data-tab="season">${'<div class="skeleton" style="height:78px;border-radius:12px"></div>'.repeat(5)}</div>
      <div class="drawer-list" data-tab="next" hidden></div>
      <div class="drawer-list" data-tab="episodes" hidden>
        ${m.episodeList.map((e) => m.onDisk.includes(e.episode)
          ? `<div class="stream"><div class="go" style="cursor:default">
            <div class="q"><b>${e.episode}</b></div>
            <div class="what"><span class="rel">${esc(e.name)}</span>${e.aired ? `<div class="meta"><span>${esc(e.aired)}</span></div>` : ''}</div></div>
            <span class="dl" title="On your PC" style="color:#7EE2A0">✓</span></div>`
          : `<div class="stream"><button class="go" data-action="episode-pick" data-episode="${e.episode}" title="Choose a source for episode ${e.episode}">
            <div class="q"><b>${e.episode}</b></div>
            <div class="what"><span class="rel">${esc(e.name)}</span>${e.aired ? `<div class="meta"><span>${esc(e.aired)}</span></div>` : ''}</div></button>
            <span class="dl" aria-hidden="true">${icons.download}</span></div>`).join('')}
      </div>
      <div class="drawer-list" data-tab="pick" hidden></div>
    </aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
  const { packs, best } = await api(`/api/anime/packs?id=${m.id}${audioQuery(m.id)}`)
  if (!document.body.contains(root)) return
  current.packs = packs
  const list = root.querySelector('.drawer-list[data-tab="season"]')
  list.innerHTML = packs.length
    ? `${best ? `<div class="label">Best pick</div>${packRow(best, packs.findIndex((s) => s.infoHash === best.infoHash && s.fileIdx === best.fileIdx), true)}` : ''}<div class="label">All season packs</div>${packs.map((s, n) => packRow(s, n, false)).join('')}`
    : '<p class="empty">No season packs found. Download episodes one at a time instead.</p>'
}

export function downloadTab(tab) {
  const root = document.getElementById('drawer-root')
  root.querySelectorAll('.drawer-filters button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab || (tab === 'pick' && b.dataset.tab === 'episodes')))
  root.querySelectorAll('.drawer-list').forEach((l) => { l.hidden = l.dataset.tab !== tab })
  if (tab === 'next') {
    const m = current.anime
    // The episode the Play button would play (on a rewatch, the one you're rewatching), or the first after it not on your PC.
    const from = current.animeNext?.id === m.id ? current.animeNext.episode : (m.list?.progress || 0) + 1
    const next = m.episodeList.find((e) => e.episode >= from && !m.onDisk.includes(e.episode))
    const list = root.querySelector('.drawer-list[data-tab="next"]')
    if (!next) list.innerHTML = '<p class="empty">Every episode after the ones you\'ve watched is on your PC.</p>'
    else if (list.dataset.episode !== String(next.episode)) episodeSources(list, next, false)
  }
}

// One episode's sources in the Download panel: like the season packs, the whole row downloads it.

function sourceRow(s, n, best) {
  return packRow(s, n, best).replaceAll('data-action="season-pack"', 'data-action="episode-source"').replaceAll('title="Download the whole season from this pack"', 'title="Download this source"')
    .replace(/<span>[^<]* per episode<\/span>/, s.size ? `<span>${esc(s.size)}</span>` : '')
}
async function episodeSources(list, e, withBack) {
  const m = current.anime
  list.dataset.episode = String(e.episode)
  const head = `<div class="label">${withBack ? `<button class="link-back" data-action="download-tab" data-tab="episodes">${icons.back}All episodes</button>` : ''}Episode ${e.episode}${e.name ? ` - ${esc(e.name)}` : ''}</div>`
  list.innerHTML = head + '<div class="skeleton" style="height:78px;border-radius:12px"></div>'.repeat(4)
  const { streams, best } = await api(`/api/anime/streams?id=${m.id}&episode=${e.episode}${audioQuery(m.id)}`).catch(() => ({ streams: [], best: null }))
  if (list.dataset.episode !== String(e.episode)) return
  list.streams = streams
  list.dataset.picked = String(e.episode)
  const bestAt = best ? streams.findIndex((s) => s.infoHash === best.infoHash && s.fileIdx === best.fileIdx) : -1
  list.innerHTML = head + (streams.length
    ? `${bestAt >= 0 ? `<div class="label">Best pick</div>${sourceRow(best, bestAt, true)}` : ''}<div class="label">All sources</div>${streams.map((s, n) => sourceRow(s, n, false)).join('')}`
    : '<p class="empty">No sources found for this episode.</p>')
}
export function pickEpisode(episode) {
  const e = current.anime.episodeList.find((x) => x.episode === Number(episode))
  if (!e) return
  downloadTab('pick')
  episodeSources(document.querySelector('#drawer-root .drawer-list[data-tab="pick"]'), e, true)
}
export async function downloadSource(n, list) {
  const m = current.anime
  const stream = list?.streams?.[n]
  const episode = Number(list?.dataset.picked)
  if (!stream || !episode) return
  closeDrawer()
  await playAnime(m.id, episode, 'download', stream)
}

export async function downloadSeason(n) {
  const m = current.anime
  const pack = current.packs[n]
  closeDrawer()
  toast(`Adding ${m.name} to Downloads…`)
  const { queued, elsewhere, missing } = await api(`/api/anime/${m.id}/download-season`, { infoHash: pack.infoHash, trackers: pack.trackers, english: wantsDub(m.id) }, { wait: 300000 })
  if (queued.length) {
    let text = `Downloading ${queued.length} episode${queued.length === 1 ? '' : 's'} of ${m.name}`
    if (elsewhere.length) text += `. Not in this pack, so from other sources: ${elsewhere.join(', ')}`
    if (missing.length) text += `. No source found for: ${missing.join(', ')}`
    toast(text, 'good')
  } else toast(missing.length ? 'No sources found for the episodes you\'re missing.' : 'Every episode is already on your PC.', missing.length ? 'bad' : 'good')
}

// Home and Anime tab cards (Continue watching, Up next): a "Filler" on a filler episode. With Skip on for that show the
// card shows the episode after the filler instead (the one Play starts).
export async function markFillerCards() {
  await Promise.all([...document.querySelectorAll('[data-filler-show]:not([data-filler-done])')].map(async (card) => {
    card.dataset.fillerDone = '1'
    const id = card.dataset.fillerShow
    const episode = Number(card.dataset.episode || card.dataset.fillerEpisode)
    const filler = await fillerOf(id)
    if (!filler.has(episode) || !card.isConnected) return
    const line = card.querySelector('.line b')
    if (skipsFiller(id)) {
      const real = pastFiller(episode, filler)
      if (card.dataset.episode) card.dataset.episode = real
      card.dataset.fillerEpisode = real
      const badge = card.querySelector('.ep')
      if (badge && /^Episode \d+$/.test(badge.textContent)) badge.textContent = `Episode ${real}`
      // Its own name no longer fits; "/ 24" (Up next) stays.
      if (line) line.innerHTML = line.innerHTML.replace(/^Episode \d+( <span>- [^<]*<\/span>)?/, `Episode ${real}`)
    } else if (line && !line.querySelector('.filler')) line.insertAdjacentHTML('beforeend', '<i class="filler">Filler</i>')
  }))
}
