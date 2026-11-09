// The Anime tab and anime pages: your AniList lists, the episodes on your PC, and everything else to stream or download.
import { api, esc, toast, clock, bg, hero, current, showSources, resumeCard, unfinished, continueRow } from './app.js'
import { openPlayer } from './player.js'
import { icons } from './icons.js'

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
     <div class="posters">${items.map((m) => animeCard(m, opts(m))).join('')}</div></section>`
  : '')

const progressText = (m) => `${m.list.progress}${m.episodes ? ` / ${m.episodes}` : ''} episode${(m.episodes || m.list.progress) === 1 ? '' : 's'}`

// ----- The Anime tab -----

// Shows on your AniList Watching list whose next episode is out.
export const waiting = (list, hidden = {}) => (list || []).filter((m) => (m.list.status === 'CURRENT' || m.list.status === 'REPEATING') && m.list.progress < (m.aired ?? m.episodes ?? Infinity)
  && hidden[m.id] !== m.list.progress + 1) // hidden with × until there's a later episode

export function upNextCard(m, disk = {}) {
  return `<div class="removable"><a class="resume" href="#" data-action="anime-next" data-id="${m.id}" data-episode="${m.list.progress + 1}">
      <div class="shot" ${bg(m.background || m.poster)}>
        <span class="ep">${disk[m.id]?.includes(m.list.progress + 1) ? 'On your PC' : 'Stream'}</span>
        <div class="play"><span>${icons.play}</span></div>
        <div class="bar"><i style="width:${m.episodes ? Math.round((m.list.progress / m.episodes) * 100) : 0}%"></i></div></div>
      <span class="name">${esc(m.name)}</span>
      <div class="line"><b>Episode ${m.list.progress + 1}${m.episodes ? ` <span>/ ${m.episodes}</span>` : ''}</b><small>${m.duration ? `${m.duration}m` : ''}</small></div>
    </a><button class="forget" data-action="hide-next" data-id="${m.id}" data-episode="${m.list.progress + 1}" data-name="${esc(m.name)}" aria-label="Hide ${esc(m.name)} until the next episode" title="Hide until the next episode">${icons.close}</button></div>`
}

export async function animePage(params) {
  const [data, progress] = await Promise.all([api('/api/anime/home'), api('/api/progress').catch(() => [])])
  // What you've watched most recently in Kotatsu (the same row as Home's, anime only).
  const going = unfinished(progress).filter((p) => p.type === 'anime')
  const disk = data.onDisk
  const list = data.list || []
  const listName = params.get('list') || 'CURRENT'
  // Shows you're watching where the next episode is out.
  const upNext = waiting(list, data.hiddenNext).filter((m) => !going.some((p) => p.id === `al${m.id}`))
  // Opening the Anime tab counts as seeing the new-episode dot.
  api('/api/news/seen', {}).then(() => { const dot = document.getElementById('anime-dot'); if (dot) dot.hidden = true }).catch(() => {})
  const slides = (upNext.length ? upNext : data.trending).filter((m) => m.background).slice(0, 5).map((m) => (upNext.length
    ? {
        over: 'Continue watching', title: m.name, background: m.background,
        chips: [`Episode ${m.list.progress + 1}`, m.episodes ? `${m.list.progress} of ${m.episodes} watched` : `${m.list.progress} watched`],
        button: `<button class="btn primary" data-action="anime-next" data-id="${m.id}" data-episode="${m.list.progress + 1}">${icons.play}Play episode ${m.list.progress + 1}</button>`,
      }
    : {
        over: 'Trending now', title: m.name, background: m.background, score: score(m),
        chips: [FORMATS[m.format] || m.format, m.year, ...m.genres.slice(0, 2)].filter(Boolean),
        button: `<a class="btn primary" href="#/anime/${m.id}">${icons.play}Watch</a>`,
      }))
  let html = hero(slides.length ? slides : [{ over: 'Anime', title: 'Anime' }])
  html += '<div class="content">'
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
      <div class="seasons" role="tablist">${TABS.filter(([s]) => counts[s] || s === 'CURRENT').map(([s, label]) => `<a role="tab" aria-selected="${s === tabNow}" class="pill ${s === tabNow ? 'on' : ''}" href="#/anime?list=${s}">${label} <small>${counts[s]}</small></a>`).join('')}</div>
      ${shown.length ? `<div class="posters">${shown.map((m) => animeCard(m, { sub: progressText(m), pct: m.episodes ? m.list.progress / m.episodes : 0, saved: Boolean(disk[m.id]) })).join('')}</div>` : '<p class="empty">Nothing here.</p>'}
    </section>`
  }
  html += grid('On your PC', data.library, (m) => ({ sub: `${disk[m.id].length} episode${disk[m.id].length === 1 ? '' : 's'}`, saved: true }), true)
  html += grid('Popular this season', data.season, (m) => ({ sub: [FORMATS[m.format], m.year].filter(Boolean).join(' · '), saved: Boolean(disk[m.id]) }))
  html += grid('Trending now', data.trending, (m) => ({ sub: [FORMATS[m.format], m.year].filter(Boolean).join(' · '), saved: Boolean(disk[m.id]) }))
  return html + '</div>'
}

// ----- One anime -----

export async function animeTitle(params, [id]) {
  const [m, progress] = await Promise.all([api(`/api/anime/${id}`), api('/api/progress')])
  current.anime = m
  current.animeProgress = progress.find((p) => p.id === `al${id}`) || null
  const watched = m.list?.progress || 0
  const chips = [
    ...(score(m) ? [`<span class="chip score">★ ${score(m)}</span>`] : []),
    ...[FORMATS[m.format] || m.format, m.episodes ? `${m.episodes} episodes` : '', STATUS[m.status], [m.season && m.season[0] + m.season.slice(1).toLowerCase(), m.year].filter(Boolean).join(' '), ...m.genres.slice(0, 3)]
      .filter(Boolean).map((c) => `<span class="chip">${esc(c)}</span>`),
  ]
  // Completed on AniList: Play carries on with the episode you're rewatching (or starts again from episode 1).
  const rewatch = current.animeProgress
  const next = m.list?.status === 'COMPLETED' && m.episodeList.length
    ? (rewatch && !rewatch.finished ? rewatch.episode : rewatch && rewatch.episode < m.episodeList.length ? rewatch.episode + 1 : 1)
    : Math.min(watched + 1, m.episodeList.length || 1)
  current.animeNext = { id: m.id, episode: next }
  // Head start for the next episode (unless it's on your PC): meets the people sharing it, downloads nothing.
  if (m.kitsu && m.episodeList.length) {
    const saved = current.animeProgress
    const ep = saved && !saved.finished ? saved.episode : next
    api('/api/warm', saved?.episode === ep && saved.stream ? { stream: saved.stream } : { anilistId: m.id, episode: ep }).catch(() => {})
  }
  let html = hero([{ background: m.background || m.poster, title: m.name }], { short: true })
  html += `<div class="content"><div class="title-top">
    <div class="cover" ${bg(m.poster)}></div>
    <div class="head">
      <h1>${esc(m.name)}</h1>
      ${m.english && m.english !== m.name ? `<div class="muted" style="font-size:16px">${esc(m.english)}${m.native ? ` · <span lang="ja">${esc(m.native)}</span>` : ''}</div>` : m.native ? `<div class="muted" lang="ja" style="font-size:16px">${esc(m.native)}</div>` : ''}
      <div class="chips" style="display:flex;flex-wrap:wrap;gap:8px">${chips.join('')}<span class="chip jp-chip" id="jp-chip" hidden></span></div>
    </div>
  </div>
  <div class="title-head">
    ${m.description ? `<p class="description" style="white-space:pre-line">${esc(m.description)}</p>` : ''}${(m.description || '').length > 240 ? '<button class="more-btn" data-action="more">More</button>' : ''}
    ${m.studios.length ? `<div class="people">Studio ${esc(m.studios.join(', '))}</div>` : ''}
  </div>
  <div class="buttons">
    ${m.episodeList.length ? `<button class="btn primary" data-action="anime-play" data-episode="${next}">${icons.play}${watched ? `Play episode ${next}` : 'Play'}</button>` : ''}
    ${m.episodeList.length && m.kitsu ? `<button class="btn" data-action="anime-download-panel">${icons.download}Download</button>` : ''}
    ${m.kitsu ? `<div class="audio-pick" role="group" aria-label="Audio"><span>Audio</span><button class="${wantsDub(m.id) ? '' : 'on'}" data-action="anime-audio" data-audio="ja" aria-pressed="${!wantsDub(m.id)}">Japanese</button><button class="${wantsDub(m.id) ? 'on' : ''}" data-action="anime-audio" data-audio="en" aria-pressed="${wantsDub(m.id)}">English</button></div>` : ''}
    ${m.loggedIn && !['CURRENT', 'REPEATING'].includes(m.list?.status) ? `<button class="btn" data-action="anime-watching" data-id="${m.id}" data-status="${m.list?.status === 'COMPLETED' ? 'REPEATING' : 'CURRENT'}" title="Puts it on your AniList so it shows in Up next on Home">${m.list?.status === 'COMPLETED' ? 'Start rewatching' : 'Add to Watching'}</button>` : ''}
    ${m.loggedIn && m.list ? `<span class="list-count">${(LISTS.find(([s]) => s === m.list.status) || [, ''])[1]}${m.list.status ? ' · ' : ''}${watched}${m.episodes ? ` of ${m.episodes}` : ''} watched</span>` : ''}
  </div>`
  if (!m.kitsu && m.episodeList.length) html += '<p class="empty">No sources can be found for this one; only episodes on your PC will play.</p>'
  html += m.episodeList.length
    ? `<section class="section" id="episode-section">${episodeSection(m, watched)}</section>`
    : '<p class="empty">No episodes out yet.</p>'
  setTimeout(() => markJapanese(m), 0)
  setTimeout(() => markFiller(m), 0)
  if (m.related.length) {
    html += `<section class="section"><div class="section-head"><h2>Related</h2></div><div class="posters">${m.related.map((r) => animeCard(r, { sub: r.relation.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) })).join('')}</div></section>`
  }
  return html + '</div>'
}

// Long anime (more than 26 episodes) get small numbered tiles in tabs of 100, like manga chapters, so there's
// no scrolling through big cards. Short ones keep the cards with pictures.
const EP_RANGE = 100
const pickedEpisodes = new Map()
function episodeSection(m, watched) {
  const list = m.episodeList
  const head = `<div class="section-head"><h2>Episodes <span class="count">${list.length}</span></h2></div>`
  if (list.length <= 26) return head + `<div class="episodes">${list.map((e) => animeEpisodeCard(m, e, watched)).join('')}</div>`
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
  if (box) box.innerHTML = episodeSection(m, m.list?.progress || 0)
  markJapanese(m)
  markFiller(m)
}

// Episodes that are all filler (not from the manga or story): a small "Filler" on them.
async function markFiller(m) {
  const r = current.filler?.id === m.id ? current.filler : { id: m.id, ...(await api(`/api/anime/${m.id}/filler`).catch(() => ({}))) }
  current.filler = r
  if (current.anime?.id !== m.id) return
  const is = new Set(r.episodes || [])
  for (const el of document.querySelectorAll('#episode-section [data-episode]')) {
    const tile = el.closest('.ch-tile, .episode')
    if (!tile || !is.has(Number(el.dataset.episode)) || tile.querySelector('.filler')) continue
    ;(tile.querySelector('.num') || tile).insertAdjacentHTML('beforeend', '<i class="filler">Filler</i>')
    if (tile.title) tile.title += ' · Filler'
  }
}

// Which episodes have Japanese subtitles (from Jimaku): a chip at the top, and a small "JP" on those episodes.
async function markJapanese(m) {
  const chip = document.getElementById('jp-chip')
  if (!chip) return
  // With English audio the Japanese subtitles chip doesn't matter, so it's hidden (the Audio switch shows it again).
  document.getElementById('page').classList.toggle('english-audio', wantsDub(m.id))
  const r = current.jpSubs?.id === m.id ? current.jpSubs : { id: m.id, ...(await api(`/api/anime/${m.id}/japanese`).catch(() => ({}))) }
  current.jpSubs = r
  if (current.anime?.id !== m.id || !document.getElementById('jp-chip')) return
  if (r.needsKey) {
    chip.innerHTML = '<a href="#/settings">Japanese subtitles: add a Jimaku key</a>'
  } else if (r.problem) {
    chip.textContent = 'Japanese subtitles: Jimaku didn\'t answer'
  } else {
    const n = r.episodes?.length || 0
    chip.textContent = !n ? 'No Japanese subtitles' : n >= m.episodeList.length ? 'Japanese subtitles' : `Japanese subtitles · ${n} of ${m.episodeList.length}`
    chip.classList.toggle('on', n > 0)
  }
  chip.hidden = false
}

function animeEpisodeCard(m, e, watched) {
  const p = current.animeProgress
  const local = m.onDisk.includes(e.episode)
  const seen = e.episode <= watched
  const watching = p && p.episode === e.episode && !p.finished && p.position > 30
  return `<div class="episode ${seen ? 'seen' : ''}">
    <button class="shot" ${bg(e.thumbnail || m.background)} data-action="anime-sources" data-episode="${e.episode}" aria-label="Choose a source for episode ${e.episode}">
      <span class="num-badge">${e.episode}</span>
      ${seen ? '<span class="watched">Watched</span>' : local ? '<span class="watched saved">On your PC</span>' : ''}
      ${watching ? `<div class="bar"><i style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i></div>` : ''}
    </button>
    <div class="num">Episode ${e.episode} <span>- ${esc(e.name)}</span></div>
    ${e.japanese ? `<div class="muted" lang="ja" style="font-size:13px;margin-top:-6px">${esc(e.japanese)}</div>` : ''}
    ${e.overview ? `<p>${esc(e.overview)}</p>` : ''}
    <div class="buttons">
      <button class="btn small primary" data-action="anime-play" data-episode="${e.episode}">${icons.play}${watching ? `Resume ${clock(p.position)}` : 'Play'}</button>
      ${local ? '<span class="btn small" aria-disabled="true">On your PC</span>' : `<button class="btn small" data-action="anime-download" data-episode="${e.episode}">${icons.download}Download</button>`}
      <button class="btn small" data-action="anime-sources" data-episode="${e.episode}">Choose source</button>
    </div>
  </div>`
}

// ----- Playing and downloading -----

// Japanese or English audio for a show: you choose on its page; Japanese unless you picked English.
export const wantsDub = (id) => { try { return localStorage.getItem(`audio:${id}`) === 'en' } catch { return false } }
const audioQuery = (id) => (wantsDub(id) ? '&audio=en' : '')

function describe(m, episode) {
  const e = m.episodeList.find((x) => x.episode === Number(episode)) || { name: '' }
  return {
    id: `al${m.id}`, type: 'anime', kind: 'anime', anilistId: m.id, name: m.name, poster: m.poster, background: m.background || m.poster,
    logo: null, country: 'Japan', dub: wantsDub(m.id), episodes: m.episodes, mal: m.mal, videoId: `al${m.id}:${episode}`, season: null, episode: Number(episode), episodeName: e.name,
  }
}

// The episode after this one, for the player's Next episode (only if it has aired).
function nextOf(m, episode) {
  const n = Number(episode) + 1
  const out = m.episodeList.some((e) => e.episode === n) && (m.aired == null || n <= m.aired)
  return out ? { label: `Episode ${n}`, play: () => playAnime(m.id, n) } : null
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
  const saved = current.animeProgress
  const resumeAt = saved?.videoId === info.videoId && !saved.finished ? saved.position : 0
  // Episodes on your PC play from there (and can be mined), unless you picked a source.
  if (mode === 'stream' && !chosen && m.onDisk.includes(info.episode)) {
    const { key } = await api('/api/anime/open-local', { meta: info })
    return openPlayer({ key, info, stream: null, resumeAt, next: nextOf(m, episode), onClose: () => window.dispatchEvent(new HashChangeEvent('hashchange')) })
  }
  let stream = chosen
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
  if (!stream && mode === 'stream' && saved?.videoId === info.videoId && saved.stream && (!info.dub || dubbed(saved.stream))) stream = saved.stream
  if (!stream) {
    const { streams, best } = await api(`/api/anime/streams?id=${m.id}&episode=${info.episode}${audioQuery(m.id)}`)
    if (!best) return toast('No sources found for this episode.', 'bad')
    // Keep the same format as the last episode: the next one from the same release (a pack with every episode),
    // as long as it has the audio this show is set to.
    const samePack = saved?.stream && streams.find((s) => s.infoHash === saved.stream.infoHash && (!info.dub || dubbed(s)))
    stream = samePack || best
  }
  // Watching an English dub (however it was started) sets the show to English from now on, so the next episode,
  // Continue watching and Up next all stay English. (Japanese is already what a show starts on.)
  if (mode === 'stream' && !info.dub && dubbed(stream) && !/dual[ ._-]?audio|multi[ ._-]?audio|\bdual\b/i.test(`${stream.release || ''} ${stream.filename || ''}`)) {
    try { localStorage.setItem(`audio:${m.id}`, 'en') } catch { /* private window */ }
    info.dub = true
  }
  const { key } = await api('/api/open', { ...stream, title: m.name, kind: 'anime', mode, meta: info })
  if (mode === 'download') return toast(`Downloading ${m.name} episode ${info.episode}`, 'good')
  openPlayer({ key, info, stream, resumeAt, next: nextOf(m, episode), otherSource: () => animeSources(m.id, Number(episode)), onClose: () => window.dispatchEvent(new HashChangeEvent('hashchange')) })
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
  await api(`/api/anime/${m.id}/list`, { status, progress: m.list?.progress || 0 })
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
    <span class="dl" aria-hidden="true">${icons.download}</span>
  </div>`
}

export async function downloadPanel() {
  const m = current.anime
  document.getElementById('drawer-root')?.remove()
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
  return packRow(s, n, best).replace('data-action="season-pack"', 'data-action="episode-source"').replace('title="Download the whole season from this pack"', 'title="Download this source"')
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
  document.getElementById('drawer-root')?.remove()
  await playAnime(m.id, episode, 'download', stream)
}

export async function downloadSeason(n) {
  const m = current.anime
  const pack = current.packs[n]
  document.getElementById('drawer-root')?.remove()
  toast(`Adding ${m.name} to Downloads…`)
  const { queued, elsewhere, missing } = await api(`/api/anime/${m.id}/download-season`, { infoHash: pack.infoHash, trackers: pack.trackers, english: wantsDub(m.id) }, { wait: 300000 })
  if (queued.length) {
    let text = `Downloading ${queued.length} episode${queued.length === 1 ? '' : 's'} of ${m.name}`
    if (elsewhere.length) text += `. Not in this pack, so from other sources: ${elsewhere.join(', ')}`
    if (missing.length) text += `. No source found for: ${missing.join(', ')}`
    toast(text, 'good')
  } else toast(missing.length ? 'No sources found for the episodes you\'re missing.' : 'Every episode is already on your PC.', missing.length ? 'bad' : 'good')
}
