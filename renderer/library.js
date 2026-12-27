// The Library: what you've planned, what's on your PC, and what you've watched and read. One page with three tabs.
import * as anime from './anime.js'
import * as manga from './manga.js'
import { animeSub, api, bg, bytes, clock, current, deleteButton, episodeLabel, esc, loadPlanned, mangaKindOf, mangaSub, planItem, posterCard } from './app.js'
import { icons } from './icons.js'
import { closeDrawer } from './motion.js'
import { isPhone } from './phone.js'

// The page address of each tab. (They were three pages once, so old links still work.)
export const TABS = new Set(['planning', 'downloads', 'history'])
const NAMES = [['planning', 'Planned', 'Search planned'], ['downloads', isPhone ? 'On your phone' : 'On your PC', 'Search downloads'], ['history', 'History', 'Search history']]
const KINDS = [['movies', 'Films'], ['shows', 'Shows'], ['anime', 'Anime'], ...['Manga', 'Manhwa', 'Manhua', 'Webtoons', 'Light novels', 'Web novels'].map((name) => [name.toLowerCase().replace(' ', '-'), name])]
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const counts = {} // tab -> how many are in it, as last seen

// kinds: [key, name, how many], shown down the left; show: the picked one, or 'all'.
function shell(tab, kinds, show, total, body, tools = '') {
  if (total != null) counts[tab] = total
  const link = (k, name, n) => `<a href="#/${tab}${k === 'all' ? '' : `?kind=${k}`}" ${k === show ? 'aria-current="true"' : ''}>${name}<small>${n}</small></a>`
  setTimeout(fillCounts, 0)
  return `<div class="lib"><header class="lib-top"><h1>Library</h1>
    <nav aria-label="Library">${NAMES.map(([k, name]) => `<a href="#/${k}" ${k === tab ? 'aria-current="page"' : ''}>${name}${k === 'history' ? '' : `<small data-count="${k}">${counts[k] ?? ''}</small>`}</a>`).join('')}</nav>
    ${tools}<label class="lib-search">${icons.search}<input id="lib-search" placeholder="${NAMES.find(([k]) => k === tab)[2]}" aria-label="${NAMES.find(([k]) => k === tab)[2]}" autocomplete="off" spellcheck="false"></label></header>
    <div class="lib-grid ${kinds.length > 1 ? '' : 'one'}">${kinds.length > 1 ? `<nav class="lib-kinds" aria-label="Kinds">${link('all', 'Everything', kinds.reduce((n, k) => n + k[2], 0))}${kinds.map((k) => link(...k)).join('')}</nav>` : ''}
      <div class="lib-main">${body}</div></div></div>`
}
const picked = (kinds, params) => (kinds.some(([k]) => k === params.get('kind')) ? params.get('kind') : 'all')
// The other tab's number, once it's known.
async function fillCounts() {
  for (const [tab, load] of [['planning', plannedLists], ['downloads', onPc]]) {
    if (counts[tab] == null) counts[tab] = (await load().catch(() => null))?.length
    const el = document.querySelector(`.lib [data-count="${tab}"]`)
    if (el) el.textContent = counts[tab] ?? ''
  }
}

// The search box: only what has the words; a heading with nothing left under it goes too.
function filter() {
  const words = (document.getElementById('lib-search')?.value || '').trim().toLowerCase()
  if (words && current.history && document.getElementById('history-days') && current.history.drawn < current.history.lines.length) return moreHistory(true)
  const has = (el) => (el.dataset.name || el.querySelector('.title')?.textContent || '').toLowerCase().includes(words)
  for (const el of document.querySelectorAll('.lib-main :is(.removable, .history-line)')) el.hidden = Boolean(words) && !has(el)
  for (const el of document.querySelectorAll('.lib-main .section')) if (el.id !== 'downloading') el.hidden = Boolean(words) && !el.querySelector(':is(.removable, .history-line):not([hidden])')
}
document.addEventListener('input', (event) => { if (event.target.id === 'lib-search') filter() })

// ----- Planned -----
// Every movie and show you bookmarked, and your AniList Planning lists of anime and manga, newest first.
async function plannedLists() {
  const [plan, animeHome, mangaHome] = await Promise.all([loadPlanned(), api('/api/anime/home').catch(() => null), api('/api/manga/home').catch(() => null)])
  const anilist = (home, kind) => (home?.list || []).filter((m) => m.list?.status === 'PLANNING').sort((a, b) => (b.list.updated || 0) - (a.list.updated || 0)).map((m) => ({ m, kind: kind || kindOfManga(m) }))
  return [...plan.map((m) => ({ m, screen: true, kind: m.type === 'movie' ? 'movies' : m.type === 'series' ? 'shows' : kindOfManga(m) })), ...anilist(animeHome, 'anime'), ...anilist(mangaHome)]
}
const kindOfManga = (m) => KINDS.find(([, name]) => name === mangaKindOf(m))?.[0] || 'manga'
// The × takes it off Planning (anime and manga: off your AniList list too).
function plannedCard({ m, screen, kind }) {
  const card = m.type === 'webnovel' ? manga.mangaCard(m, { sub: 'Web novel' }) : screen ? posterCard(m, { sub: m.year }) : kind === 'anime' ? anime.animeCard(m, { sub: animeSub(m) }) : manga.mangaCard(m, { sub: mangaSub(m) })
  return `<div class="removable">${card}<button class="forget" data-action="unplan" data-kind="${screen ? 'screen' : 'anilist'}" data-id="${esc(m.id)}" data-name="${esc(m.name)}"${screen ? ` data-item="${planItem(m)}"` : ''}
    aria-label="Remove ${esc(m.name)} from Planning" title="${screen ? 'Remove from Planning' : 'Remove from Planning and your AniList'}">${icons.close}</button></div>`
}
export async function plannedPage(params) {
  const all = await plannedLists()
  const kinds = KINDS.map(([k, name]) => [k, name, all.filter((x) => x.kind === k).length]).filter(([, , n]) => n)
  const show = picked(kinds, params)
  // Everything: a sliding row for each kind. One kind picked: all of it as a grid.
  const body = kinds.filter(([k]) => show === 'all' || show === k).map(([k, name]) => `<section class="section${show === 'all' ? '' : ' grid-section'}"><div class="section-head"><h2>${name}</h2></div>
    <div class="posters">${all.filter((x) => x.kind === k).map(plannedCard).join('')}</div></section>`).join('')
  return shell('planning', kinds, show, all.length, body || '<p class="empty">Nothing planned yet. The bookmark on a poster, or on a title’s page, adds it here (anime and manga come from your AniList Planning list).</p>')
}

// ----- On your PC -----
// One poster for each title with something on this PC, however it got here.
const isDownload = (j) => j.mode === 'download'
async function onPc(jobs) {
  const [list, found, animeHome, mangaHome] = await Promise.all([jobs || api('/api/jobs'), api('/api/local').catch(() => []), api('/api/anime/home').catch(() => null), api('/api/manga/home').catch(() => null)])
  const items = new Map()
  const known = new Map([...(mangaHome?.library || []), ...(mangaHome?.list || [])].map((m) => [String(m.id), m]))
  const add = (key, item) => { if (!items.has(key)) items.set(key, { key, jobs: [], at: 0, ...item }); return items.get(key) }
  for (const j of list.filter((x) => isDownload(x) && x.done)) {
    const m = j.meta || {}
    const reads = j.kind === 'manga' || String(m.type).startsWith('manga')
    const item = reads && m.anilistId ? add(`manga:${m.anilistId}`, { m: known.get(String(m.anilistId)) || { id: m.anilistId, name: m.name, poster: m.poster }, type: 'manga', kind: known.has(String(m.anilistId)) ? kindOfManga(known.get(String(m.anilistId))) : m.type === 'manga-novel' ? 'light-novels' : 'manga' })
      : j.kind === 'anime' && m.anilistId ? add(`anime:${m.anilistId}`, { m: { id: m.anilistId, name: m.name, poster: m.poster }, type: 'anime', kind: 'anime' })
      : /^tt/.test(m.id || '') ? add(`screen:${m.id}`, { m, type: j.kind === 'series' || m.season != null ? 'series' : 'movie', kind: j.kind === 'series' || m.season != null ? 'shows' : 'movies' })
      : add(`file:${j.key}`, { m: { name: m.name || j.title, poster: m.poster }, type: 'file', kind: j.kind === 'anime' ? 'anime' : 'movies' })
    item.jobs.push(j)
    item.at = Math.max(item.at, j.added || 0)
  }
  for (const m of found) add(`screen:${m.id}`, { type: m.type, kind: m.type === 'movie' ? 'movies' : 'shows' }).m = m
  for (const m of animeHome?.library || []) Object.assign(add(`anime:${m.id}`, { type: 'anime', kind: 'anime' }), { m, onDisk: animeHome.onDisk[m.id].length })
  for (const m of mangaHome?.library || []) Object.assign(add(`manga:${m.id}`, { type: 'manga', kind: kindOfManga(m) }), { onDisk: mangaHome.downloaded[m.id].length, m })
  return [...items.values()].sort((a, b) => b.at - a.at)
}
function pcSub({ type, kind, m, jobs, onDisk }) {
  const size = jobs.reduce((n, j) => n + (j.size || 0), 0)
  if (type === 'movie' || type === 'file') return size ? bytes(size) : String(m.year || '')
  const volumes = jobs.filter((j) => j.meta?.volume).length
  if (type === 'manga') return volumes ? count(volumes, 'volume') : onDisk ? count(onDisk, 'chapter') : ''
  return count(onDisk || m.onPC || jobs.length, 'episode')
}
function pcCard(item) {
  const { key, m, type, jobs } = item
  const sub = pcSub(item)
  const card = type === 'manga' ? manga.mangaCard(m, { sub }) : type === 'anime' ? anime.animeCard(m, { sub })
    : type === 'file' ? `<a class="poster" href="#" data-action="play-download" data-key="${esc(jobs[0].key)}"><div class="art" ${bg(m.poster)}><div class="play"><span>${icons.play}</span></div></div><span class="title" title="${esc(m.name)}">${esc(m.name)}</span><span class="sub">${esc(sub)}</span></a>`
    : posterCard({ ...m, type }, { sub, plain: true })
  // Files Kotatsu downloaded: a list of them, each with its own buttons. Ones it only found in your folders: the bin.
  const button = jobs.length ? `<button class="forget to-files" data-action="pc-files" data-key="${esc(key)}" aria-label="Files of ${esc(m.name)}" title="Files">${icons.more}</button>` : type === 'manga' ? '' : deleteButton(type, m)
  return `<div class="removable">${card}${button}</div>`
}
let shown = [] // the posters on the page
export async function onPcPage(params) {
  const jobs = await api('/api/jobs')
  shown = await onPc(jobs)
  const kinds = KINDS.map(([k, name]) => [k, name, shown.filter((x) => x.kind === k).length]).filter(([, , n]) => n)
  const show = picked(kinds, params)
  const now = downloading(jobs)
  const ready = shown.filter((x) => show === 'all' || x.kind === show)
  lastDone = doneKeys(jobs)
  return shell('downloads', kinds, show, shown.length, `<section class="section" id="downloading" ${now ? '' : 'hidden'}><div class="section-head"><h2>Downloading</h2></div><div class="lib-now" id="download-list">${now}</div></section>
    ${ready.length ? `<section class="section grid-section"><div class="section-head"><h2>Ready to watch and read</h2></div><div class="posters">${ready.map(pcCard).join('')}</div></section>` : now ? '' : '<p class="empty">Nothing downloaded yet.</p>'}`)
}

// Kept up to date while it's open (every 2 seconds). Something finished or gone: the posters are drawn again too.
const doneKeys = (jobs) => jobs.filter((j) => isDownload(j) && j.done).map((j) => j.key).sort().join()
let lastDone = ''
export async function refresh(jobs) {
  const list = document.getElementById('download-list')
  if (!list) return
  jobs ||= await api('/api/jobs').catch(() => null)
  if (!jobs || !list.isConnected) return
  const html = downloading(jobs)
  if (list.drawn !== html) list.innerHTML = list.drawn = html
  document.getElementById('downloading').hidden = !html
  if (doneKeys(jobs) === lastDone) return
  lastDone = doneKeys(jobs)
  shown = await onPc(jobs)
  const kind = new URLSearchParams(location.hash.split('?')[1]).get('kind')
  const posters = document.querySelector('.lib-main .grid-section .posters')
  if (!list.isConnected) return
  if (!posters || !shown.length) return window.dispatchEvent(new HashChangeEvent('hashchange'))
  posters.innerHTML = shown.filter((x) => !kind || x.kind === kind).map(pcCard).join('')
  counts.downloads = shown.length
  fillCounts()
  filter()
  drawFiles()
}

// A title's files, in the side panel.
let filesOf = null
export function showFiles(key) {
  const item = shown.find((x) => x.key === key)
  if (!item) return
  closeDrawer()
  filesOf = key
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Files of ${esc(item.m.name)}">
      <div class="drawer-head"><div class="art" ${bg(item.m.poster)}></div><div><b>${esc(item.m.name)}</b><span>${esc(pcSub(item))}</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button></div>
      <div class="drawer-list" id="pc-files"></div></aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
  drawFiles()
}
function drawFiles() {
  const box = document.getElementById('pc-files')
  if (!box) return
  const item = shown.find((x) => x.key === filesOf)
  if (!item?.jobs.length) return closeDrawer()
  const jobs = [...item.jobs].sort((a, b) => (a.meta?.season ?? 0) - (b.meta?.season ?? 0) || order(a) - order(b))
  box.innerHTML = jobs.map((j) => downloadRow(j, order(j) > 0)).join('')
    + (jobs.length > 1 ? `<button class="btn" data-action="group-remove" data-keys="${esc(jobs.map((j) => j.key).join(','))}" data-done="true">Delete all</button>` : '')
}

// ----- Downloads, grouped: a season's episodes, a manga's chapters or a manga's Japanese volumes are one row -----
const openGroups = new Set() // groups you've opened stay open while the list updates

function groupOf(j) {
  const m = j.meta || {}
  if (m.japanese && m.type?.startsWith('manga-raw')) return { key: `raw:${m.anilistId}`, name: `${m.name}, Japanese volumes`, unit: 'volume' }
  if (m.type === 'manga-novel') return { key: `novel:${m.anilistId}`, name: `${m.name}, light novel`, unit: 'volume' }
  if (j.kind === 'manga') return { key: `manga:${m.libraryKey || m.anilistId}`, name: `${m.name}${m.japanese ? ', Japanese' : ''}`, unit: 'chapter' }
  if (m.season != null && m.id) return { key: `series:${m.id}:${m.season}`, name: `${m.name}, season ${m.season}`, unit: 'episode' }
  if (j.kind === 'anime' && m.anilistId && m.episode != null) return { key: `anime:${m.anilistId}`, name: m.name, unit: 'episode' }
  return null
}

// What's still on its way: a season's episodes or a manga's chapters are one row.
const order = (j) => j.meta?.episode ?? j.meta?.chapter ?? j.meta?.volume ?? 0
function downloading(jobs) {
  const rows = new Map()
  for (const j of jobs.filter(isDownload)) {
    const g = groupOf(j) || { key: j.key }
    if (!rows.has(g.key)) rows.set(g.key, { ...g, jobs: [] })
    rows.get(g.key).jobs.push(j)
  }
  return [...rows.values()].filter((g) => g.jobs.some((j) => !j.done)).sort((a, b) => Math.max(...b.jobs.map((j) => j.added)) - Math.max(...a.jobs.map((j) => j.added)))
    .map((g) => (g.jobs.length === 1 ? downloadRow(g.jobs[0]) : groupRow(g))).join('')
}
export function toggleGroup(key) {
  if (!openGroups.delete(key)) openGroups.add(key)
  refresh()
}

function groupRow(g) {
  const jobs = [...g.jobs].sort((a, b) => order(a) - order(b))
  const done = jobs.filter((j) => j.done).length
  const all = jobs.length
  const allDone = done === all
  const problems = jobs.filter((j) => j.error).length
  const paused = jobs.filter((j) => !j.done && j.paused).length
  const size = jobs.reduce((n, j) => n + (j.size || 0), 0)
  const got = jobs.reduce((n, j) => n + (j.done ? j.size || 0 : j.downloaded || 0), 0)
  const progress = size ? got / size : done / all
  // Episodes from one season pack share a torrent (and its speed): count each torrent once.
  const speeds = new Map()
  for (const j of jobs) if (!j.done) speeds.set(j.infoHash || j.key, Math.max(speeds.get(j.infoHash || j.key) || 0, j.speed || 0))
  const speed = [...speeds.values()].reduce((n, v) => n + v, 0)
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
  const stats = allDone ? `Finished, ${plural(all, g.unit)}${size ? `, ${bytes(size)}` : ''}`
    : [`${done} of ${plural(all, g.unit)} done`, `${Math.floor(progress * 100)}%`, speed ? `${(speed / 1e6).toFixed(1)} MB/s` : '',
       paused ? `${paused} paused` : '', problems ? `${problems} with a problem` : ''].filter(Boolean).join(', ')
  const keys = jobs.map((j) => j.key).join(',')
  const open = openGroups.has(g.key)
  const poster = jobs[0].meta?.poster
  return `<div class="download group ${allDone ? 'done' : ''} ${open ? 'open' : ''}">
    <button class="group-head" data-action="download-group" data-group="${esc(g.key)}" aria-expanded="${open}">
      <div class="art" ${bg(poster)}></div>
      <div class="info"><b>${esc(g.name)}</b>
        <div class="meter"><i style="width:${(progress * 100).toFixed(1)}%"></i></div><span class="stats">${stats}</span></div>
      <span class="chev" aria-hidden="true">${icons.back}</span>
    </button>
    <div class="actions">
      ${allDone ? '' : paused || problems ? `<button class="btn small" data-action="group-job" data-do="resume" data-keys="${esc(keys)}">${problems ? 'Try again' : 'Resume all'}</button>`
        : `<button class="btn small" data-action="group-job" data-do="pause" data-keys="${esc(keys)}">Pause all</button>`}
      <button class="btn small" data-action="group-remove" data-keys="${esc(keys)}" data-done="${allDone}">${allDone ? 'Delete all' : 'Cancel all'}</button>
    </div>
    ${open ? `<div class="group-items">${jobs.map((j) => downloadRow(j, true)).join('')}</div>` : ''}
  </div>`
}

function downloadRow(j, inGroup = false) {
  const isNovel = j.meta?.type === 'manga-novel'
  const isManga = j.kind === 'manga' && !j.meta?.japanese && !isNovel
  const isRaw = Boolean(j.meta?.japanese)
  // Inside a group the show's name is already above, so just the episode / chapter / volume.
  const name = inGroup ? (j.meta?.chapter != null ? `Chapter ${j.meta.chapter}` : j.meta?.volume ? `Volume ${j.meta.volume}`
      : `Episode ${j.meta?.episode}${j.meta?.episodeName ? `, ${j.meta.episodeName}` : ''}`)
    : j.meta?.season ? `${j.meta.name}, ${episodeLabel(j.meta.season, j.meta.episode)}`
    : isManga ? `${j.meta.name}, Chapter ${j.meta.chapter}`
    : isRaw ? `${j.meta.name}, ${j.meta.volume ? `Volume ${j.meta.volume}` : 'Every volume'} (Japanese)`
    : isNovel ? `${j.meta.name}, Volume ${j.meta.volume} (light novel)`
    : j.kind === 'anime' && j.meta?.episode ? `${j.meta.name}, Episode ${j.meta.episode}` : (j.meta?.name || j.title)
  let stats
  if (j.error) stats = `Problem: ${esc(j.error)}`
  else if (isManga) stats = j.done ? `Finished, ${j.pages} pages` : j.pages ? `${j.downloaded} of ${j.pages} pages` : 'Waiting…'
  else if (j.done) stats = `Finished, ${bytes(j.size)}`
  else if (j.paused) stats = `Paused, ${Math.floor(j.progress * 100)}%`
  else if (!j.ready) stats = 'Finding people to download from…'
  else stats = `${Math.floor(j.progress * 100)}%, ${bytes(j.downloaded)} of ${bytes(j.size)}, ${(j.speed / 1e6).toFixed(1)} MB/s, ${j.peers} people${j.timeLeft ? `, ${clock(j.timeLeft)} left` : ''}`
  return `<div class="download ${j.done ? 'done' : ''}" data-key="${esc(j.key)}">
    <div class="art" ${bg(j.meta?.poster)}></div>
    <div class="info"><b>${esc(name)}</b><span class="file">${esc(j.fileName || '')}</span>
      <div class="meter"><i style="width:${(j.progress * 100).toFixed(1)}%"></i></div><span class="stats">${stats}</span></div>
    <div class="actions">
      ${j.done ? `<button class="btn small primary" data-action="play-download" data-key="${esc(j.key)}">${isManga || isRaw ? `${icons.manga}Read` : `${icons.play}Play`}</button>
        ${isPhone ? '' : `<button class="btn small" data-action="show-file" data-path="${esc(j.filePath)}">Show in folder</button>`}`
        : isManga ? ''
        : j.error ? `<button class="btn small" data-action="job" data-do="resume" data-key="${esc(j.key)}">Try again</button>`
        : j.paused ?`<button class="btn small" data-action="job" data-do="resume" data-key="${esc(j.key)}">Resume</button>`
        : `<button class="btn small" data-action="job" data-do="pause" data-key="${esc(j.key)}">Pause</button>`}
      <button class="btn small" data-action="remove" data-key="${esc(j.key)}" data-done="${j.done}">${j.done ? 'Delete' : 'Cancel'}</button>
    </div></div>`
}

// ----- History -----
// Everything you've watched and read lately, one line per episode, film or chapter, by day (server/history.js).
export async function historyPage(params) {
  const [lines, progress] = await Promise.all([api('/api/history'), api('/api/progress').catch(() => [])])
  const fits = { movies: (h) => h.type === 'movie', shows: (h) => h.type === 'series', anime: (h) => h.type === 'anime', manga: (h) => h.type === 'manga' || h.type === 'manga-raw', 'light-novels': (h) => h.type === 'manga-novel', 'web-novels': (h) => h.type === 'manga-webnovel' }
  const kinds = KINDS.filter(([k]) => fits[k]).map(([k, name]) => [k, name, lines.filter(fits[k]).length]).filter(([, , n]) => n)
  const show = picked(kinds, params)
  // Where you are in each title now: its newest line gets Resume (older ones open the title's page).
  current.history = { lines: show === 'all' ? lines : lines.filter(fits[show]), now: new Map(progress.map((p) => [p.id, p])), drawn: 0 }
  setTimeout(() => moreHistory(), 0)
  return shell('history', kinds, show, null, lines.length ? '<div id="history-days" class="history-days"></div><div class="history-more"></div>'
    : '<p class="empty">Nothing yet. Every episode, film and chapter you watch or read shows up here, newest first.</p>', lines.length ? '<button class="btn small" data-action="history-clear">Clear history</button>' : '')
}
// ----- History -----
// How many days ago a time was (0 = today).
function daysAgo(at) {
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  return Math.round((start(new Date()) - start(new Date(at))) / 86400000)
}
// The heading a time goes under: Today, Yesterday, This week, This month, then the month (and year when it isn't this one).
// Wide groups, so each row fills up with cards instead of one card a day.
function dayName(at) {
  const d = new Date(at)
  const now = new Date()
  const days = daysAgo(at)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'This week'
  if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()) return 'Earlier this month'
  return d.toLocaleDateString(undefined, { month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}
// When on a card: the time for today and yesterday, the weekday this week, else the date.
function whenLabel(at) {
  const d = new Date(at)
  const days = daysAgo(at)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (days <= 1) return time
  if (days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}
// Where a line takes you: the title's own page.
const historyHref = (h) => (h.type === 'movie' || h.type === 'series' ? `#/title/${h.type}/${h.id}`
  : h.type === 'anime' && h.anilistId ? `#/anime/${h.anilistId}`
  : h.type === 'manga-webnovel' ? `#/manga/${h.id}`
  : String(h.type).startsWith('manga') && h.anilistId ? `#/manga/${h.anilistId}` : '')
function historyWhat(h) {
  if (h.type === 'movie') return 'Film'
  if (h.type === 'series') return `${episodeLabel(h.season, h.episode)}${h.episodeName ? `, ${h.episodeName}` : ''}`
  if (h.type === 'anime') return `Episode ${h.episode}${h.episodeName ? `, ${h.episodeName}` : ''}`
  if (h.type === 'manga') return `Chapter ${h.episode}`
  if (h.type === 'manga-raw') return `Volume ${h.episode}, Japanese`
  if (h.type === 'manga-novel') return `Volume ${h.episode}${h.episodeName ? `, ${h.episodeName}` : ''}`
  if (h.type === 'manga-webnovel') return h.episodeName || `Chapter ${h.episode}`
  return h.episodeName || (h.episode != null ? `Part ${h.episode}` : '')
}
// One History row: small picture, the title and episode to read down, when and how far on the right.
// Where you are in that title now plays on click; older rows open its page.
function historyLine(h, now) {
  const reading = String(h.type).startsWith('manga')
  const novel = h.type === 'manga-novel' || h.type === 'manga-webnovel'
  const pct = novel ? h.position / 100 : h.position / (h.duration || 1)
  const left = reading ? (novel ? `${Math.round(h.position)}% read` : `Page ${h.position} of ${h.duration}`) : `${Math.max(1, Math.round((h.duration - h.position) / 60))}m left`
  const p = now.get(h.id)
  const resumable = p && p.videoId === h.videoId && !p.finished
  const href = historyHref(h)
  const open = resumable ? `href="#" data-action="resume" data-id="${esc(h.id)}"` : `href="${href || '#'}"`
  return `<div class="history-line" data-name="${esc(`${h.name} ${h.english || ''}`.toLowerCase())}"><a class="history-open" ${open}>
    <div class="thumb" ${bg(h.background || h.poster)}>${resumable ? `<span class="go">${icons.play}</span>` : ''}${h.finished ? '' : `<i style="width:${Math.round(Math.min(1, Math.max(0, pct)) * 100)}%"></i>`}</div>
    <div class="words"><b>${esc(h.name)}</b><span>${esc(historyWhat(h))}</span></div>
    <div class="when"><time>${whenLabel(h.at)}</time>${h.finished ? `<span class="done">${icons.check}${reading ? 'Read' : 'Watched'}</span>` : `<span class="${resumable ? 'going' : ''}">${left}</span>`}</div>
  </a><button class="history-x" data-action="history-remove" data-key="${esc(h.key)}" aria-label="Remove ${esc(h.name)} from History" title="Remove from History">${icons.close}</button></div>`
}
// The next lines of History (150 at a time), under their day headings.
const HISTORY_STEP = 150
export function moreHistory(all = false) {
  const h = current.history
  const box = document.getElementById('history-days')
  if (!h || !box) return
  const next = h.lines.slice(h.drawn, all ? undefined : h.drawn + HISTORY_STEP)
  let html = ''
  let carry = '' // lines of the day already on the page (Show more carrying on with it)
  let open = false
  let day = h.drawn ? dayName(h.lines[h.drawn - 1].at) : null
  for (const line of next) {
    const name = dayName(line.at)
    if (name !== day) {
      if (open) html += '</div></section>'
      html += `<section class="section history-day"><div class="section-head"><h2>${esc(name)}</h2></div><div class="history-lines">`
      open = true
      day = name
    }
    if (open) html += historyLine(line, h.now)
    else carry += historyLine(line, h.now)
  }
  if (open) html += '</div></section>'
  if (carry) box.querySelector('.history-day:last-of-type .history-lines')?.insertAdjacentHTML('beforeend', carry)
  if (html) box.insertAdjacentHTML('beforeend', html)
  h.drawn += next.length
  const more = document.querySelector('.history-more')
  if (more) more.innerHTML = h.drawn < h.lines.length ? `<button class="btn" data-action="history-more">Show more</button>` : ''
  filter()
}
