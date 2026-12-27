// Kotatsu's pages. Each page is drawn from data the local server gives, then clicks are handled in one place.
import { openPlayer } from './player.js'
import * as anime from './anime.js'
import * as manga from './manga.js'
import * as novel from './novel.js'
import { icons } from './icons.js'
import * as goal from './goal.js'
import { isPhone } from './phone.js'
import { closeDrawer, watchBanner } from './motion.js'

const page = document.getElementById('page')

// Extra tabs: optional local add-ons (not part of the public code) can add a tab with addTab(name, tab).
// tab: { label, icon, search, filters(), searchPage(q, params), page(params, rest), actions: { name: fn(dataset) }, ownArt }
const extraTabs = {}
export function addTab(name, tab) {
  extraTabs[name] = tab
  const link = Object.assign(document.createElement('a'), { href: `#/${name}`, hidden: true, title: tab.label })
  link.dataset.tab = name
  link.setAttribute('aria-label', tab.label)
  link.innerHTML = `${tab.icon || ''}<span class="rail-name">${tab.label}</span>`
  document.querySelector('.rail a[data-tab="downloads"]')?.before(link)
  return link
}
const extraAction = (name) => Object.values(extraTabs).find((t) => t.actions?.[name])?.actions[name]
window.addEventListener('error', (e) => console.log('page error:', e.message, e.filename, e.lineno))
window.addEventListener('unhandledrejection', (e) => console.log('page error:', e.reason?.stack || e.reason))

// ----- Helpers -----

// Pages warmed up before you click (a pointer resting on a poster or pill, a finger touching it): the page asks for the
// same thing a moment later and gets the answer already on its way. Kept for 20 seconds.
const warm = new Map()
export function warmUp(path) {
  const now = Date.now()
  for (const [k, w] of warm) if (now - w.at > 20000) warm.delete(k)
  if (warm.has(path)) return
  const promise = api(path)
  promise.catch(() => warm.delete(path))
  warm.set(path, { promise, at: now })
}
export async function api(path, body, { wait, until } = {}) { // until: a signal that gives up on it sooner
  if (body === undefined && warm.has(path)) {
    const w = warm.get(path)
    warm.delete(path)
    if (Date.now() - w.at < 20000) return w.promise
  }
  // Never wait forever: a page that hears nothing for a while shows Try again instead of loading for ever.
  const limit = AbortSignal.timeout(wait || (body === undefined ? 30000 : 90000))
  const signal = until ? AbortSignal.any([limit, until]) : limit
  let response
  try {
    response = await fetch(path, body === undefined ? { signal } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    })
  } catch (error) {
    throw new Error(error.name === 'TimeoutError' ? 'Kotatsu took too long to answer. Try again in a moment.' : error.message)
  }
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Something went wrong')
  return data
}

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
// A title's YouTube trailer, shown on its page beside the poster and name (nothing plays until you press it).
export const trailerFrame = (yt) => (/^[\w-]{11}$/.test(yt || '')
  ? `<div class="trailer"><iframe src="https://www.youtube-nocookie.com/embed/${yt}?rel=0&modestbranding=1&playsinline=1" title="Trailer" loading="lazy" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>` : '')
export const bg = (url) => (url ? `style="background-image:url('${esc(url)}')"` : '')

export function toast(text, kind = '') {
  const el = document.createElement('div')
  el.className = `toast ${kind}`
  el.textContent = text
  document.getElementById('toasts').append(el)
  setTimeout(() => el.remove(), 4000)
}

export function clock(seconds) {
  seconds = Math.max(0, Math.floor(seconds || 0))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

const minutesLeft = (p) => `${Math.max(1, Math.round((p.duration - p.position) / 60))}m left`
const cacheText = (n) => (n > 1e6 ? `${bytes(n)} of pictures and streaming leftovers Kotatsu can make again. Your downloads are never touched.` : 'Empty. Your downloads are never touched.')
const bytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(0)} MB`)
const episodeLabel = (season, episode) => `S${season} E${episode}`

// Side bar icons
const RAIL_NAMES = { home: 'Home', movies: 'Film &amp; TV', anime: 'Anime', manga: 'Manga', planning: 'Planning', history: 'History', downloads: 'Downloads', settings: 'Settings' }
icons.planning ||= icons.plan
for (const link of document.querySelectorAll('.rail a[data-tab]')) link.insertAdjacentHTML('afterbegin', `${icons[link.dataset.tab]}<span class="rail-name">${RAIL_NAMES[link.dataset.tab]}</span>`)

// ----- Pieces used on several pages -----

// The page of what a Continue card is for (the anime, show, movie or manga), from the button beside its ×.
const pageOf = (p) => (p.type === 'anime' ? `#/anime/${p.anilistId || String(p.id).replace(/^al/, '')}`
  : String(p.type).startsWith('manga') ? `#/manga/${p.anilistId || String(p.id).replace(/^mg(jc?|n)?/, '')}` : `#/title/${p.type === 'movie' ? 'movie' : 'series'}/${p.id}`)
const pageButton = (p) => `<a class="forget to-page" href="${pageOf(p)}" aria-label="Go to the page for ${esc(p.name)}" title="Go to the page">${icons.info}</a>`
// The × that takes something out of Continue watching (shown on hover).
const forgetButton = (p) => `<button class="forget" data-action="forget" data-id="${esc(p.id)}" data-name="${esc(p.name)}" aria-label="Remove ${esc(p.name)} from Continue watching" title="Remove from Continue watching">${icons.close}</button>`

// The bin on "On your PC" posters: deletes that title's files.
export const deleteButton = (type, m) => `<button class="forget" data-action="delete-files" data-type="${type}" data-id="${esc(m.id)}" data-name="${esc(m.name)}" aria-label="Delete ${esc(m.name)} from your PC" title="Delete from your PC">${icons.trash}</button>`

// Movies you've seen (your Letterboxd, finished in Kotatsu, or marked here) carry the eye; it's also the button that
// marks one seen or not seen (on hover; a long press on the phone).
const seenLabel = (on) => (on ? 'Mark as not seen' : 'Mark as seen')
const seenId = (item) => (item.type === 'anime' ? `al${item.id}` : item.type === 'manga' ? `mg${item.id}` : item.id)
const seenButton = (item) => `<button class="seen-toggle" data-action="seen" data-id="${esc(seenId(item))}" data-seen="${Boolean(item.seen)}" aria-pressed="${Boolean(item.seen)}" aria-label="${seenLabel(item.seen)}: ${esc(item.name)}" title="${seenLabel(item.seen)}">${icons.seen}</button>`

// Planning: movies and shows you want to watch later. The bookmark on a poster (on hover, like the eye) or on a
// title page adds one; it sits in the Planning row on Home and Film & TV until you start it or mark it seen.
const planned = new Set()
let plannedReady = null
export const loadPlanned = () => (plannedReady = api('/api/planning').then((list) => {
  planned.clear()
  for (const m of list) planned.add(m.id)
  return list
}).catch(() => []))
const isScreen = (item) => item.type === 'movie' || item.type === 'series'
const planLabel = (on) => (on ? 'Remove from Planning' : 'Add to Planning')
const planItem = (m) => esc(JSON.stringify({ id: m.id, type: m.type, name: m.name, poster: m.poster, background: m.background, logo: m.logo, year: m.year }))
const planButton = (item) => (isScreen(item) && !item.seen ? `<button class="plan-toggle" data-action="plan" data-id="${esc(item.id)}" data-item="${planItem(item)}" aria-pressed="${planned.has(item.id)}" aria-label="${planLabel(planned.has(item.id))}: ${esc(item.name)}" title="${planLabel(planned.has(item.id))}">${icons.plan}</button>` : '')
export const planBig = (m) => `<button class="btn plan-btn" data-action="plan" data-id="${esc(m.id)}" data-item="${planItem(m)}" aria-pressed="${planned.has(m.id)}" title="${planLabel(planned.has(m.id))}">${icons.plan}<span>${planned.has(m.id) ? 'In Planning' : 'Add to Planning'}</span></button>`

// Any card with the eye around it (movies and shows everywhere; anime and manga in Recommended).
const seenCard = (item, card, extra = '') => `<div class="removable seenable${item.seen ? ' is-seen' : ''}${planned.has(item.id) ? ' is-planned' : ''}">${card}${seenButton(item)}${planButton(item)}${extra}</div>`

// The Planning row (Home has anime from your AniList Planning list in it too), newest first.
const planningRow = (items) => (items.length ? `<section class="section planning"><div class="section-head"><h2>Planning <span class="count">${items.length}</span></h2></div>
  <div class="posters">${items.map((m) => (m.type === 'anime' ? anime.animeCard(m, { sub: m.year }) : posterCard(m, { sub: m.year }))).join('')}</div></section>` : '')

function posterCard(item, { tag, sub, pct, removable, plain, extra } = {}) {
  const href = item.type === 'anime' ? `#/anime/${item.anilistId || String(item.id).replace(/^al/, '')}`
    : item.type === 'manga' ? `#/manga/${item.anilistId || String(item.id).replace(/^mg/, '')}` : item.type === 'webnovel' ? `#/manga/${item.id}` : `#/title/${item.type}/${item.id}`
  if (removable) return `<div class="removable">${posterCard(item, { tag, sub, pct })}${forgetButton(item)}</div>`
  if ((item.type === 'movie' || item.type === 'series') && !plain) return seenCard(item, posterCard(item, { tag, sub, pct, plain: true }), extra)
  return `<a class="poster" href="${href}">
    <div class="art" ${bg(item.poster)}>
      <div class="play"><span>${icons.play}</span></div>
      ${pct ? `<div class="bar"><i style="width:${Math.round(pct * 100)}%"></i></div>` : ''}
      ${tag ? `<span class="tag ${tag === 'On your PC' ? 'saved' : ''}">${esc(tag)}</span>` : ''}
      ${item.badge && !tag ? `<span class="score">${esc(item.badge)}</span>` : item.rating && !tag ? `<span class="score">${esc(item.rating)}</span>` : ''}
    </div>
    <span class="title" title="${esc(item.name)}">${esc(item.name)}</span>
    ${sub ? `<span class="sub">${esc(sub)}</span>` : ''}
  </a>`
}

const kindTag = (type) => ({ series: 'Show', anime: 'Anime', manga: 'Manga' }[type] || 'Movie')

export function resumeCard(p) {
  const line = p.type === 'movie' ? '<b>Movie</b>'
    : p.type === 'manga' ? `<b>Chapter ${p.episode}</b>` : p.type === 'manga-raw' ? `<b>Volume ${p.episode} <span>- Japanese</span></b>`
    : p.type === 'manga-novel' ? `<b>Volume ${p.episode} <span>- ${esc(p.episodeName || 'Light novel')}</span></b>`
    : p.type === 'manga-webnovel' ? `<b>Chapter ${p.episode} <span>- Web novel</span></b>`
    : `<b>Episode ${p.episode} <span>- ${esc(p.episodeName || p.name)}</span></b>`
  const badge = p.type === 'series' ? episodeLabel(p.season, p.episode) : p.type === 'anime' ? `Episode ${p.episode}` : p.type === 'manga' ? `Chapter ${p.episode}` : p.type === 'manga-raw' ? `第${p.episode}巻` : p.type === 'manga-novel' ? `Vol. ${p.episode}` : p.type === 'manga-webnovel' ? `Chapter ${p.episode}` : ''
  // Anime episodes get "Filler" on them (or, with Skip on for the show, the episode after) once the list is in.
  const filler = p.type === 'anime' ? ` data-filler-show="${esc(p.anilistId || String(p.id).replace(/^al/, ''))}" data-filler-episode="${p.episode}"` : ''
  return `<div class="removable"><a class="resume" href="#" data-action="resume" data-id="${esc(p.id)}"${filler}>
    <div class="shot" ${bg(p.background || p.poster)}>
      ${badge ? `<span class="ep">${badge}</span>` : ''}
      <div class="play"><span>${icons.play}</span></div>
      <div class="bar"><i style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i></div></div>
    <span class="name">${esc(p.name)}</span>
    <div class="line">${line}<small>${p.upNext ? 'Up next' : (p.type === 'manga-novel' || p.type === 'manga-webnovel') ? `${p.position}% read` : p.type.startsWith('manga') ? `Page ${p.position} of ${p.duration}` : minutesLeft(p)}</small></div>
  </a>${pageButton(p)}${forgetButton(p)}</div>`
}

// The row at the top of Home, Anime, Movies & Shows and Manga: what you watched or read most recently, newest first.
// The same cards and the same order on every tab (each tab only shows its own kind).
export const CONTINUE_MAX = 8

// Banner slides for what you're part-way through (Home and Movies & Shows open with these).
const continueSlides = (going) => going.slice(0, 3).map((p) => ({
  over: p.type.startsWith('manga') ? 'Continue reading' : 'Continue watching', title: p.name, background: p.background, logo: p.logo,
  chips: [p.type === 'series' ? `${episodeLabel(p.season, p.episode)}${p.episodeName ? ` · ${p.episodeName}` : ''}`
    : p.type === 'anime' ? `Episode ${p.episode}${p.episodeName ? ` · ${p.episodeName}` : ''}`
    : p.type === 'manga' ? `Chapter ${p.episode}` : p.type === 'manga-raw' ? `Volume ${p.episode} (Japanese)`
    : p.type === 'manga-novel' ? `Volume ${p.episode}${p.episodeName ? ` · ${p.episodeName}` : ''}`
    : p.type === 'manga-webnovel' ? (p.episodeName || `Chapter ${p.episode}`) : 'Movie',
  p.upNext ? 'Up next' : (p.type === 'manga-novel' || p.type === 'manga-webnovel') ? `${p.position}% read` : p.type.startsWith('manga') ? `Page ${p.position} of ${p.duration}` : minutesLeft(p)],
  button: `<button class="btn primary" data-action="resume" data-id="${esc(p.id)}">${icons.play}${p.upNext ? 'Play' : 'Resume'}</button>`,
}))
export const continueRow = (items) => (items.length ? `<div class="resume-row">${items.slice(0, CONTINUE_MAX).map(resumeCard).join('')}</div>` : '')

// The banner. Several slides crossfade every few seconds, like Seanime's; one slide just sits there.
// Each slide: { over, title, background, logo, blurb, chips: [text], score, button: html }
export function hero(slides, { short = false } = {}) {
  current.slides = slides
  current.slide = 0
  return `<div class="ambient" id="ambient" ${bg(slides[0]?.background)}></div>
  ${short ? '<button class="back" data-action="back" aria-label="Back">' + icons.back + '</button>' : ''}
  <section class="hero ${short ? 'short' : ''}" id="hero">
    ${slides.map((s, i) => `<div class="slide ${i === 0 ? 'on' : ''}" ${bg(s.background)}></div>`).join('')}
    ${short ? '' : `<div class="hero-text"><div class="hero-words">${heroWords(slides[0])}</div>
      ${slides.length > 1 ? `<div class="dots">${slides.map((_, i) => `<button class="${i === 0 ? 'on' : ''}" data-action="slide" data-n="${i}" aria-label="Show ${esc(slides[i].title)}"></button>`).join('')}</div>` : ''}
    </div>`}
  </section>`
}

function heroWords(s) {
  if (!s) return ''
  const title = s.logo
    ? `<img class="hero-logo" src="${esc(s.logo)}" alt="${esc(s.title)}" onerror="this.replaceWith(Object.assign(document.createElement('h1'),{textContent:this.alt}))">`
    : `<h1>${esc(s.title)}</h1>`
  const chips = [...(s.score ? [`<span class="chip score">★ ${esc(s.score)}</span>`] : []), ...(s.chips || []).map((c) => `<span class="chip">${esc(c)}</span>`)]
  return `<div class="over">${esc(s.over)}</div>${title}
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
    ${s.blurb ? `<p class="blurb">${esc(s.blurb)}</p>` : ''}
    ${s.button ? `<div class="buttons">${s.button}</div>` : ''}`
}

function showSlide(n, swiped = false) {
  const el = document.getElementById('hero')
  if (!el || !current.slides?.length) return
  current.slide = (n + current.slides.length) % current.slides.length
  el.querySelectorAll('.slide').forEach((s, i) => s.classList.toggle('on', i === current.slide))
  el.querySelectorAll('.dots button').forEach((d, i) => d.classList.toggle('on', i === current.slide))
  const ambient = document.getElementById('ambient')
  const art = current.slides[current.slide].background
  if (ambient && art) ambient.style.backgroundImage = `url('${art.replace(/'/g, '%27')}')`
  const words = el.querySelector('.hero-words')
  if (words) {
    words.innerHTML = heroWords(current.slides[current.slide])
    words.style.animation = 'none'
    void words.offsetWidth
    // Swiped: motion.js slides the new words in from the side instead of rising.
    if (!swiped) words.style.animation = 'rise .45s ease-out both'
  }
}
setInterval(() => {
  if (current.slides?.length > 1 && !document.getElementById('player-root').innerHTML && !document.querySelector('#hero.dragging')) showSlide(current.slide + 1)
}, 9000)
watchBanner((step) => showSlide(current.slide + step, true), () => current.slides?.length || 0)

const skeleton = `<div class="skeleton skeleton-hero"></div><div class="content">
  <div class="skeleton skeleton-line"></div>
  <div class="posters">${'<div class="skeleton skeleton-poster"></div>'.repeat(7)}</div></div>`

// What's part-way through, plus the next episode of shows whose last-watched episode is finished. An episode after the
// first counts as soon as it's opened: closing episode 6 within 5 s took the show out of Continue watching altogether.
export const unfinished = (list) => list
  .filter((p) => (!p.finished && (String(p.type).startsWith('manga') ? p.position >= 1 : p.position > 5 || p.episode > 1)) || (p.finished && p.next))
  .map((p) => (p.finished ? { ...p, ...p.next, position: 0, upNext: true } : p))

// Popular rows and banners leave out movies and shows you've seen (search still finds them, last; Continue watching shows a
// rewatch as usual, since it comes from where you are, not from what you've seen).
const unseen = (list) => list.filter((m) => !m.seen)
// Recommended for you (server/recs.js): kinds -> { kind: [cards] }; a page shows nothing until there are picks.
export async function recommended(kinds) {
  const lists = await Promise.all(kinds.map((k) => api(`/api/recommended?kind=${k}`).catch(() => [])))
  return Object.fromEntries(kinds.map((k, i) => [k, lists[i]]))
}
// Because you watched X, genre rows and genre chips for Film & TV, Anime or Manga (/api/discover). Each tab's own.
// (Looked up when drawn: the genre lists are further down.) The same genres as the search filter.
const DISCOVER_TAB = { film: 'movies', anime: 'anime', manga: 'manga' }
// The page never waits for these: discoverRows gives two empty boxes at once (top and genres) and fills them when the
// rows arrive (the very first time they're still being worked out, so it asks again every few seconds for a while).
export function discoverRows(tab, kind = null) {
  const id = `discover-${tab}-${Date.now()}`
  // Fills whichever boxes the page has (a kind's page has only the top one), then makes the new rows slide.
  const fill = (d) => {
    const boxes = ['top', 'genres'].map((part) => [part, document.getElementById(`${id}-${part}`)]).filter(([, box]) => box)
    if (!boxes.length) return false
    for (const [part, box] of boxes) box.outerHTML = discoverHtml(tab, ofKind(d, kind), part)
    makeCarousels(document.getElementById('page'))
    return true
  }
  const ask = (left) => api(`/api/discover?tab=${tab}`).then((d) => {
    if (d?.pending && left > 0) return setTimeout(() => ask(left - 1), 4000)
    if (d && !fill(d) && left > 0) setTimeout(() => ask(left - 1), 300) // the page isn't drawn yet
  }).catch(() => {})
  setTimeout(() => ask(15), 0)
  return { boxes: true, id }
}
// One kind only (a pill picked): each row keeps that kind, rows left short go, and the genre rows are the kind's own
// (kindRows), not these.
const ofKind = (d, kind) => {
  if (!kind || !d || d.boxes) return d
  const keep = (rows) => rows.map((row) => ({ ...row, list: row.list.filter(kind.fits) })).filter((row) => row.list.length >= 4)
  return { ...d, because: keep(d.because || []), extra: [], genres: [] } // (New this year is one of the kind's own rows)
}
// part 'top': Because you watched X and New this year (under Recommended); 'genres': the chips and genre rows (lower down).
export function discoverHtml(tab, d, part) {
  if (!d) return ''
  if (d.boxes) return `<div id="${d.id}-${part}"></div>`
  const page = DISCOVER_TAB[tab]
  const watched = tab === 'manga' ? 'read' : 'watched'
  const row = (title, items, more = '') => recommendedRow(title, items, more)
  let html = ''
  if (part === 'top') {
    for (const b of d.because) html += row(`Because you ${watched} <span class="because-name">${esc(b.name)}</span>`, b.list)
    for (const x of d.extra) html += row(esc(x.title), x.list, x.more)
    return html
  }
  // (No block of genre buttons here: the Genre filter at the top of the page does that, and every row has See all.)
  for (const g of d.genres) html += row(esc(g.genre), g.list, `#/${page}?genre=${encodeURIComponent(g.genre)}${tab === 'film' ? '' : '&sort=POPULARITY_DESC'}`)
  return html
}

export const recommendedRow = (title, items, more = '') => (items.length
  ? `<section class="section"><div class="section-head"><h2>${title}</h2>${more ? `<a class="see-all" href="${more}">See all</a>` : ''}</div><div class="posters">${items.map((m) => (m.type === 'anime' ? seenCard(m, anime.animeCard(m, { sub: m.year }))
    : m.type === 'manga' ? seenCard(m, manga.mangaCard(m, { sub: m.year })) : posterCard(m, { sub: m.year }))).join('')}</div></section>`
  : '')


const popularSlides = (movies, shows) => [...unseen(movies).slice(0, 3), ...unseen(shows).slice(0, 2)].filter((m) => m.background).map((m) => ({
  over: 'Popular', title: m.name, background: m.background, logo: m.logo, score: m.rating,
  chips: [m.year, ...m.genres.slice(0, 2)].filter(Boolean), blurb: m.description,
  button: `<a class="btn primary" href="#/title/${m.type}/${m.id}">${icons.play}Watch</a>`,
}))

// ----- Search: the same box at the top of Home, Movies & Shows, Anime and Manga -----
// Each tab searches its own things; Home searches everything.

const SEARCH = {
  home: 'Search anime, manga, movies and shows',
  movies: 'Search movies and shows',
  anime: 'Search anime',
  manga: 'Search manga',
}
const searchText = (tab) => SEARCH[tab] || extraTabs[tab]?.search

// Filters under the search box: each tab has its own. Any mix works, with or without words; with no words it lists
// everything that fits.
const THIS_YEAR = new Date().getFullYear()
const YEARS = Array.from({ length: THIS_YEAR - 1959 }, (_, i) => String(THIS_YEAR + 1 - i)).map((y) => [y, y])
const named = (list) => list.map((x) => [x, x])
const ANIME_GENRES = named(['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'])
const SCREEN_GENRES = named(['Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'Game-Show', 'History', 'Horror', 'Music', 'Musical', 'Mystery', 'News', 'Reality-TV', 'Romance', 'Sci-Fi', 'Sport', 'Talk-Show', 'Thriller', 'War', 'Western'])
// AniList's tags (themes, settings, who it's written for): many more ways in than its genres.
const ANIME_TAGS = named(['Afterlife', 'Agriculture', 'Alchemy', 'Aliens', 'Alternate Universe', 'Amnesia', 'Anti-Hero', 'Archery', 'Artificial Intelligence',
  'Assassins', 'Band', 'Baseball', 'Basketball', 'Battle Royale', 'Body Swapping', 'Boxing', "Boys' Love", 'Card Battle', 'Cars',
  'Cohabitation', 'Coming of Age', 'Conspiracy', 'Cosmic Horror', 'Creature Taming', 'Crime', 'Criminal Organization', 'Cultivation',
  'Curses', 'Cute Girls Doing Cute Things', 'Cyberpunk', 'Death Game', 'Delinquents', 'Demons', 'Detective', 'Dinosaurs', 'Dragons',
  'Dungeon', 'Dystopian', 'Elf', 'Ensemble Cast', 'Episodic', 'Espionage', 'Exorcism', 'Fake Relationship', 'Family Life',
  'Female Protagonist', 'Food', 'Football', 'Found Family', 'Fugitive', 'Gambling', 'Gangs', 'Ghost', 'Gods', 'Gore', 'Guns', 'Henshin',
  'Historical', 'Idol', 'Isekai', 'Iyashikei', 'Josei', 'Kaiju', 'Kemonomimi', 'Kingdom Management', 'Lost Civilization', 'Love Triangle',
  'Mafia', 'Magic', 'Maids', 'Male Protagonist', 'Martial Arts', 'Medieval', 'Military', 'Monster Girl', 'Mythology', 'Natural Disaster',
  'Necromancy', 'Ninja', 'Noir', 'Office', 'Orphan', 'Pandemic', 'Parenthood', 'Pirates', 'Police', 'Politics', 'Post-Apocalyptic',
  'Primarily Adult Cast', 'Primarily Female Cast', 'Prison', 'Real Robot', 'Reincarnation', 'Revenge', 'Reverse Isekai', 'Robots',
  'Rock Music', 'Royal Affairs', 'Samurai', 'School', 'Seinen', 'Shapeshifting', 'Shoujo', 'Shounen', 'Space', 'Space Opera', 'Steampunk',
  'Super Power', 'Super Robot', 'Superhero', 'Survival', 'Swordplay', 'Teacher', 'Time Loop', 'Time Manipulation', 'Tokusatsu', 'Tragedy',
  'Travel', 'Unrequited Love', 'Urban Fantasy', 'Vampire', 'Video Games', 'Villainess', 'Virtual World', 'Volleyball', 'Witch', 'Wuxia',
  'Yakuza', 'Youkai', 'Yuri', 'Zombie'])
// Film & TV's themes, finer than its genres (from TMDB's keywords; the same names as THEMES in server/recs.js).
const SCREEN_THEMES = named(['Aliens', 'Assassin', 'Based on a book', 'Based on a comic', 'Based on a true story', 'Boxing', 'Car chase & racing', 'Christmas',
  'Cold War', 'Coming of age', 'Con artist', 'Conspiracy', 'Cop', 'Courtroom', 'Cyberpunk', 'Dark comedy', 'Demons', 'Dinosaurs', 'Disaster', 'Dragons',
  'Dystopia', 'Feel-good', 'Found footage', 'Gangster', 'Ghosts', 'Hacker', 'Heist', 'High school', 'Martial arts', 'Military', 'Mockumentary',
  'Monster & kaiju', 'Mythology', 'Pirates', 'Post-apocalyptic', 'Prison', 'Psychological', 'Revenge', 'Road trip', 'Robots & AI', 'Romantic comedy',
  'Samurai', 'Serial killer', 'Slasher', 'Space', 'Sports', 'Spy', 'Superhero', 'Survival', 'Sword & sorcery', 'Time loop', 'Time travel',
  'Treasure hunt', 'Twist ending', 'Vampires', 'Video games', 'Werewolves', 'Witches', 'World War II', 'Zombies'])
const MIN_SCORE = [['85', '85+ score'], ['80', '80+ score'], ['70', '70+ score'], ['60', '60+ score']]
const MIN_RATING = [['8', 'IMDb 8+'], ['7', 'IMDb 7+'], ['6', 'IMDb 6+']]
const COUNTRIES = [['JP', 'Japan'], ['KR', 'Korea'], ['CN', 'China']]
const SOURCES = [['MANGA', 'From a manga'], ['LIGHT_NOVEL', 'From a light novel'], ['WEB_NOVEL', 'From a web novel'], ['ORIGINAL', 'Original story'], ['VIDEO_GAME', 'From a game'], ['VISUAL_NOVEL', 'From a visual novel']]
const SHARED_GENRES = named(['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller'])
const LIST_STATUS = [['RELEASING', 'Airing'], ['FINISHED', 'Finished'], ['NOT_YET_RELEASED', 'Upcoming'], ['HIATUS', 'On hiatus'], ['CANCELLED', 'Cancelled']]
const ANILIST_SORT = [['POPULARITY_DESC', 'Most popular'], ['SCORE_DESC', 'Top rated'], ['TRENDING_DESC', 'Trending'], ['START_DATE_DESC', 'Newest'], ['START_DATE', 'Oldest'], ['TITLE_ROMAJI', 'A to Z']]
// Home and Movies & Shows order every row themselves (AniList's own orders are on Anime and Manga).
const SCREEN_SORT = [['rating', 'Top rated (IMDb)'], ['critics', 'Critics (Rotten Tomatoes)'], ['audience', 'Audience (Rotten Tomatoes)'], ['newest', 'Newest'], ['oldest', 'Oldest']]
const FILTERS = {
  home: [
    { key: 'kind', hidden: true, options: [['anime', 'Anime'], ['manga', 'Manga'], ['movies', 'Movies'], ['shows', 'Shows']] }, // the type picker in the search box
    { key: 'genre', label: 'Genre', options: SHARED_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'sort', label: 'Order', options: SCREEN_SORT },
  ],
  anime: [
    { key: 'genre', label: 'Genre', options: ANIME_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'season', label: 'Season', options: [['WINTER', 'Winter'], ['SPRING', 'Spring'], ['SUMMER', 'Summer'], ['FALL', 'Fall']] },
    { key: 'format', hidden: true }, // picked with the pills under the banner (TV series, movies, OVAs...)
    { key: 'status', label: 'Status', options: LIST_STATUS },
    { key: 'tag', label: 'Theme', options: ANIME_TAGS },
    { key: 'source', label: 'Based on', options: SOURCES },
    { key: 'country', label: 'Country', options: COUNTRIES },
    { key: 'minScore', label: 'Score', options: MIN_SCORE },
    { key: 'sort', label: 'Order', options: ANILIST_SORT },
  ],
  manga: [
    { key: 'genre', label: 'Genre', options: ANIME_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    // Format and Country aren't in the bar: the pills under the banner pick them (manga, manhwa, manhua, light novels).
    { key: 'format', hidden: true },
    { key: 'country', hidden: true },
    { key: 'webtoon', hidden: true },
    { key: 'status', label: 'Status', options: LIST_STATUS },
    { key: 'tag', label: 'Theme', options: ANIME_TAGS },
    { key: 'minScore', label: 'Score', options: MIN_SCORE },
    { key: 'sort', label: 'Order', options: ANILIST_SORT },
    // The Web novels pill's own filters (the novel site's genres and lists; AniList's above don't apply to it).
    { key: 'wgenre', label: 'Genre', webnovel: true, options: [['action', 'Action'], ['adventure', 'Adventure'], ['comedy', 'Comedy'], ['drama', 'Drama'], ['eastern-fantasy', 'Eastern fantasy'], ['fantasy', 'Fantasy'],
      ['fantasy-romance', 'Fantasy romance'], ['game', 'Game'], ['harem', 'Harem'], ['historical', 'Historical'], ['horror', 'Horror'], ['isekai', 'Isekai'], ['josei', 'Josei'], ['magic', 'Magic'],
      ['martial-arts', 'Martial arts'], ['mecha', 'Mecha'], ['military', 'Military'], ['mystery', 'Mystery'], ['psychological', 'Psychological'], ['romance', 'Romance'], ['school-life', 'School life'],
      ['sci-fi', 'Sci-fi'], ['seinen', 'Seinen'], ['shoujo', 'Shoujo'], ['shounen', 'Shounen'], ['slice-of-life', 'Slice of life'], ['sports', 'Sports'], ['supernatural', 'Supernatural'],
      ['suspense_thriller', 'Thriller'], ['travel_through_time', 'Time travel'], ['tragedy', 'Tragedy'], ['urban-life', 'Urban life'], ['video-games', 'Video games'], ['virtual-reality', 'Virtual reality'],
      ['wuxia', 'Wuxia'], ['xianxia', 'Xianxia'], ['xuanhuan', 'Xuanhuan']] },
    { key: 'wstatus', label: 'Status', webnovel: true, options: [['Ongoing', 'Ongoing'], ['Completed', 'Completed']] },
    { key: 'wsort', label: 'Order', webnovel: true, options: [['popular', 'Most read'], ['updated', 'Recently updated'], ['newest', 'Newest']] },
  ],
  movies: [
    { key: 'kind', hidden: true }, // picked with the pills under the banner (movies or shows)
    { key: 'genre', label: 'Genre', options: SCREEN_GENRES },
    { key: 'theme', label: 'Theme', options: SCREEN_THEMES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'minRating', label: 'Rating', options: MIN_RATING },
    { key: 'sort', label: 'Order', options: SCREEN_SORT },
    // Leaves out the movies and shows you've seen (the eye), here on the page, so a page of only seen ones moves on.
    { key: 'hideSeen', label: 'Seen', options: [['hide', 'Hide seen']] },
  ],
}
const filtersFor = (tab) => (extraTabs[tab] ? extraTabs[tab].filters?.() || [] : FILTERS[tab] || [])
// The main kinds on each tab, one click each, as pills under the banner and over the results (the same as a Format or
// Type filter, which the filter bar then leaves out). Other filters stay as they are when you switch.
const KINDS = {
  anime: [['All', {}], ['TV series', { format: 'TV' }], ['Movies', { format: 'MOVIE' }], ['OVAs', { format: 'OVA' }], ['Web series', { format: 'ONA' }], ['Specials', { format: 'SPECIAL' }]],
  movies: [['All', {}], ['Movies', { kind: 'movies' }], ['Shows', { kind: 'shows' }]],
  manga: [['All', {}], ['Manga', { country: 'JP', format: 'MANGA' }], ['Manhwa', { country: 'KR', format: 'MANGA' }], ['Webtoons', { format: 'MANGA', webtoon: '1' }], ['Manhua', { country: 'CN', format: 'MANGA' }], ['Light novels', { format: 'NOVEL' }], ['Web novels', { format: 'WEBNOVEL' }]],
}
const kindKeys = (tab) => [...new Set((KINDS[tab] || []).flatMap(([, want]) => Object.keys(want)))]
const kindNow = (tab, params) => (KINDS[tab] || []).find(([, want]) => kindKeys(tab).every((k) => (params.get(k) || '') === (want[k] || '')))
// The name of the kind picked, for the heading over the results (fallback when it's everything or something else).
export const kindName = (tab, params, fallback) => { const k = kindNow(tab, params); return k && k[0] !== 'All' ? k[0] : fallback }
// The address for one kind on a tab: the other filters stay, except the ones that don't apply to it (web novels have
// their own filters, w...). keepWords: the words typed stay too.
function kindHash(tab, params, kind, keepWords = true) {
  const keys = kindKeys(tab), novels = kind[1].format === 'WEBNOVEL'
  const p = new URLSearchParams()
  for (const [k, v] of params) if (!keys.includes(k) && (keepWords || k !== 'q') && (k === 'q' || /^w[a-z]/.test(k) === novels)) p.set(k, v)
  for (const [k, v] of Object.entries(kind[1])) p.set(k, v)
  return `#/${tab}${p.toString() ? `?${p}` : ''}`
}
export function kindPills(tab, params = new URLSearchParams()) {
  if (!KINDS[tab]) return ''
  const on = kindNow(tab, params)
  return `<div class="seasons kind-pills" role="tablist" aria-label="Kind">${KINDS[tab].map((kind) =>
    `<a role="tab" class="pill ${kind === on ? 'on' : ''}" aria-selected="${kind === on}" href="${kindHash(tab, params, kind, false)}">${kind[0]}</a>`).join('')}</div>`
}
// The type picker at the start of the search box: the tab's own kinds (the same as the pills); on Home, every kind,
// each taking you to its own tab (with the words typed).
const ALL_OF = { anime: 'All anime', manga: 'All manga', movies: 'Movies & shows' }
const HOME_TYPES = [['Everything', 'home', {}], ['Anime', 'anime', {}], ['Movies', 'movies', { kind: 'movies' }], ['Shows', 'movies', { kind: 'shows' }],
  ...KINDS.manga.filter(([name]) => name !== 'All').map(([name, want]) => [name, 'manga', want])]
function typeChoices(tab, params) {
  if (tab === 'home') return HOME_TYPES.map(([label, to, want]) => ({ label, to: `#/${to}${Object.keys(want).length ? `?${new URLSearchParams(want)}` : ''}`, on: to === 'home' }))
  if (!KINDS[tab]) return null
  const on = kindNow(tab, params)
  return KINDS[tab].map((kind) => ({ label: kind[0] === 'All' ? ALL_OF[tab] : kind[0], to: kindHash(tab, params, kind, false), on: kind === on }))
}
function typePicker(tab, params) {
  const list = typeChoices(tab, params)
  if (!list) return ''
  return `<label class="type-pick"><span class="sr">Type</span><select data-type-pick aria-label="Type">${list.map((c) => `<option value="${esc(c.to)}" ${c.on ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>`
}
// A kind picked (pills or the type picker) and nothing else: a page like the tab's own, with rows of that kind only.
const onlyKind = (tab, params) => { const k = kindNow(tab, params); return Boolean(k && k[0] !== 'All' && [...params.keys()].every((key) => key === 'list' || kindKeys(tab).includes(key))) }
const filtersOn = (tab, params) => filtersFor(tab).some((f) => params.get(f.key))
const webNovelsPicked = (tab, params) => tab === 'manga' && params.get('format') === 'WEBNOVEL'
function filterBar(tab, params) {
  // Web novels come from a novel site, not AniList: they have their own filters instead of AniList's.
  const novels = webNovelsPicked(tab, params)
  const list = filtersFor(tab).filter((f) => !f.hidden && Boolean(f.webnovel) === novels)
  if (!list.length) return ''
  // One Filters button by the search box (with how many are on); its panel has a picker per filter, each named. It
  // stays open while you pick (each pick redraws the page) until you click elsewhere or press Esc.
  const on = list.filter((f) => params.get(f.key)).length
  return `<details class="filter-bar" data-tab="${tab}" ${filtersOpen ? 'open' : ''}><summary class="filter-toggle ${on ? 'on' : ''}">${icons.filter || ''}<span>Filters</span>${on ? `<b>${on}</b>` : ''}</summary>
    <div class="filter-panel">${list.map((f) => {
    const value = params.get(f.key) || ''
    return `<label class="filter ${value ? 'on' : ''}"><span class="filter-name">${esc(f.label)}</span><select id="filter-${tab}-${f.key}" data-filter="${f.key}">
      <option value="">Any</option>${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
  }).join('')}${on ? '<button class="filter-clear" data-action="filters-clear">Clear filters</button>' : ''}</div></details>`
}
let filtersOpen = false
document.addEventListener('toggle', (event) => { if (event.target.matches?.('.filter-bar')) filtersOpen = event.target.open }, true)
const closeFilters = () => { filtersOpen = false; for (const d of document.querySelectorAll('.filter-bar[open]')) d.open = false }
document.addEventListener('pointerdown', (event) => { if (filtersOpen && !event.target.closest('.filter-bar')) closeFilters() })
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && filtersOpen) closeFilters() })
// The address for a tab with words and filters (only the ones picked).
function searchHash(tab, q, values) {
  const p = new URLSearchParams()
  if (q) p.set('q', q)
  // A filter that isn't in the bar (the kind picked with the pills) stays as it is.
  const now = new URLSearchParams(location.hash.split('?')[1] || '')
  for (const f of filtersFor(tab)) {
    const value = f.hidden ? now.get(f.key) : values[f.key]
    if (value) p.set(f.key, value)
  }
  const s = p.toString()
  return `#/${tab}${s ? `?${s}` : ''}`
}
// The filters picked now (from the bar under the search box).
function filterValues(tab) {
  const out = {}
  for (const s of document.querySelectorAll(`.filter-bar[data-tab="${tab}"] select`)) if (s.value) out[s.dataset.filter] = s.value
  return out
}
const typedWords = (tab) => document.querySelector(`form[data-form="search"][data-tab="${tab}"] input`)?.value.trim() || ''

const searchBox = (tab, q = '', params = new URLSearchParams()) => {
  const picker = typePicker(tab, params)
  const k = KINDS[tab] && kindNow(tab, params)
  const words = k && k[0] !== 'All' ? `Search ${KIND_NOUN[tab]?.[k[0]] || k[0].toLowerCase()}` : searchText(tab)
  return `<form class="search top-search ${picker ? 'typed' : ''}" data-form="search" data-tab="${tab}" role="search">${picker}${icons.search}
  <input name="q" aria-label="${words}" placeholder="${words}" value="${esc(q)}" autocomplete="off" spellcheck="false"></form>${filterBar(tab, params)}`
}

// One search result's card, by kind (also for the ones loaded later as you scroll).
const animeSub = (m) => [m.year, m.format === 'MOVIE' || !m.episodes ? '' : `${m.episodes} episode${m.episodes === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
const mangaSub = (m) => [m.year, m.chapters ? `${m.chapters} chapters` : ''].filter(Boolean).join(' · ')
const resultCard = (kind, m) => (kind === 'anime' ? (m.catalogue ? posterCard(m, { sub: String(m.year || '').slice(0, 4) }) : anime.animeCard(m, { sub: animeSub(m) }))
  : kind === 'manga' ? manga.mangaCard(m, { sub: mangaSub(m) })
  : kind === 'webnovel' ? manga.mangaCard({ id: `wn-${m.id}`, name: m.title, poster: m.cover }, { sub: m.chapters ? `${m.chapters} chapters${m.status ? ` · ${m.status}` : ''}` : 'Web novel' })
  : posterCard(m, { sub: m.year }))

// The grid of one kind of result: the next page is fetched when you get near its end, until there's nothing new.
function moreResults() {
  const section = page.querySelector('.grid-section[data-more]')
  const sentinel = section?.querySelector('.more-sentinel')
  if (!sentinel) return
  const ticket = current.ticket
  let busy = false
  const seenHref = new Set([...section.querySelectorAll('.posters a[href]')].map((a) => a.getAttribute('href')))
  const finish = () => { observer.disconnect(); sentinel.outerHTML = '<p class="more-end">That\'s everything.</p>' }
  const observer = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting || busy || ticket !== current.ticket) return
    busy = true
    const next = Number(section.dataset.page) + 1
    const found = await api(`${section.dataset.more}&page=${next}`).catch(() => null)
    if (ticket !== current.ticket) return observer.disconnect()
    if (!found) { busy = false; return } // a hiccup: tried again when you scroll
    // Hide seen: a page of only seen ones is skipped and the next one asked for straight away.
    const shown = 'hideSeen' in section.dataset ? found.filter((m) => !m.seen) : found
    if (found.length && !shown.length) {
      section.dataset.page = String(next)
      busy = false
      observer.unobserve(sentinel), observer.observe(sentinel)
      return
    }
    const box = document.createElement('div')
    box.innerHTML = shown.map((m) => resultCard(section.dataset.kind, m)).join('')
    const fresh = [...box.children].filter((card) => {
      const href = card.querySelector('a[href]')?.getAttribute('href') || card.getAttribute('href')
      if (!href || seenHref.has(href)) return false
      seenHref.add(href)
      return true
    })
    section.dataset.page = String(next)
    if (!fresh.length) return finish()
    section.querySelector('.posters').append(...fresh)
    busy = false
    // Still near the end (a short page on a tall screen): ask again straight away.
    if (sentinel.getBoundingClientRect().top < page.clientHeight + 800) observer.unobserve(sentinel), observer.observe(sentinel)
  }, { root: page, rootMargin: '0px 0px 900px 0px' })
  observer.observe(sentinel)
}

async function searchPage(tab, q, params = new URLSearchParams()) {
  if (extraTabs[tab]) return extraTabs[tab].searchPage(q, params)
  if (webNovelsPicked(tab, params)) return webNovelResults(q, params)
  const enc = encodeURIComponent(q)
  const kind = params.get('kind') || ''
  // Which lists to look in: the tab's own (Home: all), narrowed by the kind filter.
  const want = (k) => (tab === 'home' || tab === k || (tab === 'movies' && (k === 'movie' || k === 'series')))
    && (!kind || kind === k || (kind === 'movies' && k === 'movie') || (kind === 'shows' && k === 'series'))
  const pick = (keys) => keys.filter((k) => params.get(k)).map((k) => `&${k}=${encodeURIComponent(params.get(k))}`).join('')
  const none = Promise.resolve([])
  const urls = {
    anime: `/api/anime/browse?search=${enc}${pick(['genre', 'year', 'season', 'format', 'status', 'tag', 'source', 'country', 'minScore', ...(tab === 'home' ? [] : ['sort'])])}`,
    manga: `/api/manga/browse?search=${enc}${pick(['genre', 'year', 'format', 'country', 'webtoon', 'status', 'tag', 'minScore', ...(tab === 'home' ? [] : ['sort'])])}`,
    movie: `/api/catalog?type=movie&search=${enc}${pick(['genre', 'theme', 'year', 'sort', 'minRating'])}`,
    series: `/api/catalog?type=series&search=${enc}${pick(['genre', 'theme', 'year', 'sort', 'minRating'])}`,
  }
  // Web novels (read chapter by chapter from a site) when you search the Manga tab by name for all kinds or light novels.
  const novelsToo = tab === 'manga' && q.length > 1 && ['', 'NOVEL'].includes(params.get('format') || '') && !params.get('country') && !params.get('webtoon')
  const webNovelsFound = novelsToo ? api(`/api/webnovels/search?q=${enc}`).catch(() => []) : none
  // Hide seen: movies and shows you've seen are left out; pages of only seen ones are skipped (a few at most).
  const hideSeen = tab === 'movies' && params.get('hideSeen') === 'hide'
  let lastPage = 1
  const unseenOnly = async (url) => {
    let out = []
    for (let p = 1; p <= 6; p++) {
      const found = await api(p === 1 ? url : `${url}&page=${p}`).catch(() => [])
      lastPage = Math.max(lastPage, p)
      out = [...out, ...found.filter((m) => !m.seen)]
      if (!found.length || out.length >= 20) break
    }
    return out
  }
  const fetchKind = (k) => (hideSeen && (k === 'movie' || k === 'series') ? unseenOnly(urls[k]) : api(urls[k]).catch(() => []))
  let [animeFound, mangaFound, movies, shows] = await Promise.all(['anime', 'manga', 'movie', 'series'].map((k) => (want(k) ? fetchKind(k) : none)))
  const webNovels = (await webNovelsFound).slice(0, 12).map((r) => ({ id: `wn-${r.id}`, name: r.title, poster: r.cover }))
  // Ones with a poster come first (the order is otherwise kept).
  const withArtFirst = (items) => [...items].sort((a, b) => Number(!a.poster) - Number(!b.poster))
  const row = (title, items, card) => (items.length
    ? `<section class="section"><div class="section-head"><h2>${title} <span class="count">${items.length}</span></h2></div><div class="posters">${withArtFirst(items).map(card).join('')}</div></section>` : '')
  const webNovelRow = row('Web novels', webNovels, (m) => manga.mangaCard(m, { sub: 'Web novel' }))
  // The kind whose list has a title with the words you typed nearest its top comes first.
  const words = q.toLowerCase()
  const hit = (items) => {
    const at = items.findIndex((m) => String(m.name || '').toLowerCase().includes(words))
    return at < 0 ? Infinity : at
  }
  // Anime that are also in the movies and shows catalogue go under Anime (from the list of which IMDb titles are anime).
  if (want('anime') && movies.length + shows.length) {
    const same = await api(`/api/anime/same-as?items=${[...movies, ...shows].map((m) => `${m.type}:${m.id}`).join(',')}`).catch(() => null)
    if (same) {
      // Japanese animation that isn't on AniList moves into the Anime rows as it is (it still opens its own page).
      const animated = new Set(same.animated || [])
      const moved = [...movies, ...shows].filter((m) => animated.has(m.id)).map((m) => ({ ...m, catalogue: true, format: m.type === 'movie' ? 'MOVIE' : 'TV' }))
      movies = movies.filter((m) => !same.matches[m.id] && !animated.has(m.id))
      shows = shows.filter((m) => !same.matches[m.id] && !animated.has(m.id))
      const have = new Set(animeFound.map((m) => m.id))
      animeFound = [...animeFound, ...(same.media || []).filter((m) => !have.has(m.id)), ...moved]
    }
  }
  // Anime are in Stremio's catalogue of movies and shows too: those are left out when the same title (from the same
  // year or the next) is already under Anime. A live-action version, made in another year, stays.
  const squashTitle = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '')
  const yearOf = (y) => Number(String(y || '').match(/\d{4}/)?.[0]) || 0
  const animeTitles = animeFound.filter((m) => !m.catalogue).flatMap((m) => [m.name, m.english, m.romaji, ...(m.synonyms || [])].map(squashTitle).filter((t) => t.length > 2).map((t) => [t, yearOf(m.year)]))
  // Nearly the same title counts ("Bonds Beyond Time" and "3D Bonds Beyond Time"): most pairs of letters in common.
  const pairs = (t) => { const out = new Map(); for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) || 0) + 1); return out }
  const alike = (a, b) => {
    if (a === b) return true
    const pa = pairs(a)
    let shared = 0
    for (const [p, n] of pairs(b)) shared += Math.min(n, pa.get(p) || 0)
    return (2 * shared) / (a.length + b.length - 2) >= 0.8
  }
  const sameAsAnime = (item) => {
    const t = squashTitle(item.name)
    const y = yearOf(item.year)
    return t.length > 2 && animeTitles.some(([k, ay]) => (!ay || !y || Math.abs(ay - y) <= 1) && alike(k, t))
  }
  movies = movies.filter((m) => !sameAsAnime(m))
  shows = shows.filter((m) => !sameAsAnime(m))
  animeFound = animeFound.filter((m) => !m.catalogue || !sameAsAnime(m))
  // Top rated / Newest / Oldest (Home and Movies & Shows) orders every row; ratings on one scale (AniList's are out of
  // 100, IMDb's out of 10). Otherwise anime and manga are oldest first, unless AniList's own order was picked.
  const rate = (m) => (m.score != null ? m.score / 10 : Number(m.rating) || 0)
  const ORDER = {
    rating: (a, b) => rate(b) - rate(a),
    // Rotten Tomatoes (movies and shows; the server has put them in order already). Anime and manga have no
    // Rotten Tomatoes score, so they go by their rating.
    critics: (a, b) => (b.rtCritics ?? -1) - (a.rtCritics ?? -1) || rate(b) - rate(a),
    audience: (a, b) => (b.rtAudience ?? -1) - (a.rtAudience ?? -1) || rate(b) - rate(a),
    newest: (a, b) => yearOf(b.year) - yearOf(a.year),
    oldest: (a, b) => (yearOf(a.year) || 9999) - (yearOf(b.year) || 9999),
  }
  const order = ORDER[params.get('sort')]
  const rtField = params.get('sort') === 'critics' ? 'rtCritics' : params.get('sort') === 'audience' ? 'rtAudience' : null
  if (rtField) {
    const badge = (m) => (m[rtField] != null ? { ...m, badge: `${rtField === 'rtCritics' ? '🍅' : '🍿'} ${m[rtField]}%` } : m)
    movies = movies.map(badge)
    shows = shows.map(badge)
  }
  // Oldest first only for a search by name (a series' parts in order); browsing by filters keeps AniList's popular order.
  const byYear = (list) => (order ? [...list].sort(order) : params.get('sort') || !q ? list : [...list].sort(ORDER.oldest))
  if (order) { movies = [...movies].sort(order); shows = [...shows].sort(order) }
  const kinds = (list, groups) => groups.map(([title, formats]) => [title, byYear(list.filter((m) => formats.includes(m.format || 'OTHER')))])
  const animeKinds = kinds(animeFound, [['Anime series', ['TV', 'TV_SHORT']], ['Anime movies', ['MOVIE']], ['Anime specials & OVAs', ['OVA', 'ONA', 'SPECIAL', 'MUSIC', 'OTHER']]])
  const mangaKinds = kinds(mangaFound, [['Manga', ['MANGA', 'OTHER']], ['Light novels', ['NOVEL']], ['One-shots', ['ONE_SHOT']]])
  // All of one kind (the Anime and Manga tabs, a Type filter, or only one row found): one grid that keeps loading more
  // as you scroll down, instead of a single sliding row.
  const oneKind = tab === 'anime' || tab === 'manga' ? tab
    : [['anime', animeFound], ['manga', mangaFound], ['movie', movies], ['series', shows]].filter(([, l]) => l.length).length === 1
      ? [['anime', animeFound], ['manga', mangaFound], ['movie', movies], ['series', shows]].find(([, l]) => l.length)[0] : null
  if (oneKind) {
    const list = { anime: byYear(animeFound), manga: byYear(mangaFound), movie: movies, series: shows }[oneKind]
    const title = oneKind === 'manga' ? kindName('manga', params, 'Manga') : oneKind === 'anime' ? kindName('anime', params, 'Anime') : { movie: 'Movies', series: 'Shows' }[oneKind]
    if (!list.length && !webNovels.length) return `<div class="content search-results"><p class="empty">${q ? `Nothing found for “${esc(q)}”.` : 'Nothing matches these filters.'}</p></div>`
    return `<div class="content search-results">${kindPills(tab, params)}${webNovelRow}<section class="section grid-section" data-more="${esc(urls[oneKind])}" data-kind="${oneKind}" data-page="${hideSeen ? lastPage : 1}"${hideSeen ? ' data-hide-seen' : ''}>
      <div class="section-head"><h2>${title}</h2></div><div class="posters">${withArtFirst(list).map((m) => resultCard(oneKind, m)).join('')}</div>
      <div class="more-sentinel"><div class="spinner"></div></div></section></div>`
  }
  const rows = [
    ...animeKinds.map(([title, list]) => [hit(list), row(title, list, (m) => resultCard('anime', m))]),
    ...mangaKinds.map(([title, list]) => [hit(list), row(title, list, (m) => resultCard('manga', m))]),
    [hit(movies), row('Movies', movies, (m) => posterCard(m, { sub: m.year }))],
    [hit(shows), row('Shows', shows, (m) => posterCard(m, { sub: m.year }))],
  ]
  const results = rows.map((r, i) => [...r, i]).sort((a, b) => a[0] - b[0] || a[2] - b[2]).map((r) => r[1]).join('')
  return `<div class="content search-results">${kindPills(tab, params)}${results || `<p class="empty">${q ? `Nothing found for “${esc(q)}”.` : 'Nothing matches these filters.'}</p>`}</div>`
}

// The Web novels pill: the most read ones (more as you scroll), or the ones matching what you typed.
async function webNovelResults(q, params) {
  const picked = ['genre', 'status', 'sort'].filter((k) => params.get(`w${k}`)).map((k) => `&${k}=${encodeURIComponent(params.get(`w${k}`))}`).join('')
  const POPULAR = `/api/webnovels/popular?list=all${picked}`
  const list = await api(q ? `/api/webnovels/search?q=${encodeURIComponent(q)}` : POPULAR).catch(() => [])
  if (!list.length) return `<div class="content search-results">${kindPills('manga', params)}<p class="empty">${q ? `No web novels found for “${esc(q)}”.` : "Couldn't reach the web novel site. Try again in a little while."}</p></div>`
  return `<div class="content search-results">${kindPills('manga', params)}<section class="section grid-section" data-kind="webnovel"${q ? '' : ` data-more="${POPULAR}" data-page="1"`}>
    <div class="section-head"><h2>${q ? 'Web novels' : picked ? 'Web novels' : 'Popular web novels'}</h2></div><div class="posters">${list.map((m) => resultCard('webnovel', m)).join('')}</div>
    ${q ? '' : '<div class="more-sentinel"><div class="spinner"></div></div>'}</section></div>`
}

// ----- One kind's own page (Manhwa, Light novels, TV series, Shows...) -----
// Picked with the pills or the type picker: the same layout as the tab's main page (banner, then rows), of that kind
// only. The first rows come at once; the genre rows are asked for as you scroll near them (AniList only allows so many
// questions a minute). Every row has See all: the grid of that kind with the row's genre or order.
const KIND_NOUN = {
  anime: { 'TV series': 'anime series', Movies: 'anime movies', OVAs: 'OVAs', 'Web series': 'web series', Specials: 'specials' },
  movies: { Movies: 'movies', Shows: 'shows' },
}
const KIND_GENRES = {
  anime: ['Action', 'Romance', 'Comedy', 'Fantasy', 'Drama', 'Adventure', 'Slice of Life', 'Mystery', 'Sci-Fi', 'Psychological', 'Supernatural', 'Horror', 'Sports'],
  manga: ['Action', 'Romance', 'Fantasy', 'Comedy', 'Drama', 'Adventure', 'Slice of Life', 'Mystery', 'Psychological', 'Supernatural', 'Sci-Fi', 'Horror'],
  movies: ['Action', 'Comedy', 'Drama', 'Thriller', 'Romance', 'Sci-Fi', 'Horror', 'Crime', 'Adventure', 'Fantasy', 'Mystery', 'Animation', 'Family', 'Documentary'],
  webnovel: [['fantasy', 'Fantasy'], ['xianxia', 'Xianxia'], ['xuanhuan', 'Xuanhuan'], ['martial-arts', 'Martial arts'], ['romance', 'Romance'], ['action', 'Action'], ['adventure', 'Adventure'],
    ['isekai', 'Isekai'], ['game', 'Game'], ['harem', 'Harem'], ['sci-fi', 'Sci-fi'], ['urban-life', 'Urban life'], ['historical', 'Historical'], ['mystery', 'Mystery'], ['horror', 'Horror']],
}
const shelf = (title, items, kind, more) => (items.length
  ? `<section class="section"><div class="section-head"><h2>${title}</h2>${more ? `<a class="see-all" href="${esc(more)}">See all</a>` : ''}</div><div class="posters">${items.slice(0, 24).map((m) => resultCard(kind, m)).join('')}</div></section>` : '')
const lazyShelf = (title, url, kind, more) => `<section class="section lazy-row" data-url="${esc(url)}" data-kind="${kind}" data-title="${esc(title)}" data-more="${esc(more)}"><div class="section-head"><h2>${esc(title)}</h2></div>
  <div class="posters">${'<div class="skeleton skeleton-poster"></div>'.repeat(7)}</div></section>`
function kindSlide(kind, m) {
  if (kind === 'webnovel') return { over: 'Popular', title: m.title, background: m.cover, chips: [m.chapters ? `${m.chapters} chapters` : '', m.status].filter(Boolean), button: `<a class="btn primary" href="#/manga/wn-${esc(m.id)}">${icons.manga}Read</a>` }
  if (kind === 'movie' || kind === 'series') return { over: 'Popular', title: m.name, background: m.background, logo: m.logo, score: m.rating, chips: [m.year, ...(m.genres || []).slice(0, 2)].filter(Boolean), blurb: m.description, button: `<a class="btn primary" href="#/title/${m.type}/${m.id}">${icons.play}Watch</a>` }
  const href = `#/${kind}/${m.id}`
  return { over: 'Popular', title: m.name, background: m.background, score: m.score ? (m.score / 10).toFixed(1) : '', chips: [m.year, ...(m.genres || []).slice(0, 2)].filter(Boolean),
    button: kind === 'anime' ? `<a class="btn primary" href="${href}">${icons.play}Watch</a>` : `<a class="btn primary" href="${href}">${icons.manga}Read</a>` }
}
// Which kind a manga is, for Planning's sections (by country first, so a Korean webtoon is under Manhwa).
export const mangaKindOf = (m) => (m.type === 'webnovel' || String(m.id).startsWith('wn-') ? 'Web novels' : m.format === 'NOVEL' ? 'Light novels'
  : m.country === 'KR' ? 'Manhwa' : m.country === 'CN' || m.country === 'TW' ? 'Manhua' : m.strip ? 'Webtoons' : 'Manga')
// Does a title belong to a pill's kind? (The same as the pill's filters on AniList: Manhwa has Korean webtoons too.)
function fitsKind(tab, want, m) {
  if (!m) return false
  if (tab === 'movies') return want.kind === 'shows' ? m.type === 'series' : m.type === 'movie'
  if (tab === 'anime') return want.format === 'TV' ? ['TV', 'TV_SHORT'].includes(m.format) : m.format === want.format
  if (want.format === 'WEBNOVEL') return mangaKindOf(m) === 'Web novels'
  if (want.format === 'NOVEL') return m.format === 'NOVEL'
  if (m.format === 'NOVEL' || mangaKindOf(m) === 'Web novels') return false
  if (want.webtoon) return Boolean(m.strip)
  return want.country === 'CN' ? ['CN', 'TW'].includes(m.country) : m.country === want.country
}
// The kind picked on a tab's page (null for All): its name, the word for it in headings, and which titles fit.
export function pageKind(tab, params) {
  const k = KINDS[tab] && kindNow(tab, params)
  if (!k || k[0] === 'All') return null
  const want = k[1]
  return {
    name: k[0], want, noun: KIND_NOUN[tab]?.[k[0]] || k[0].toLowerCase(), webnovel: want.format === 'WEBNOVEL',
    fits: (m) => fitsKind(tab, want, m),
    // The page's own address with more on it (Your list's tabs).
    hash: (extra) => { const p = new URLSearchParams(want); for (const [a, b] of Object.entries(extra)) p.set(a, b); return `#/${tab}?${p}` },
  }
}
// Continue watching / reading for one kind: anime and manga need AniList's word on what each one is (asked for the ones
// the page doesn't know yet).
export async function goingOfKind(tab, kind, going, known = []) {
  if (!kind) return going
  if (tab === 'movies') return going.filter((p) => kind.fits(p))
  if (kind.webnovel) return going.filter((p) => p.type === 'manga-webnovel')
  if (tab === 'manga' && kind.want.format === 'NOVEL') return going.filter((p) => p.type === 'manga-novel' || (p.type === 'manga' && known.find((m) => m.id === p.anilistId)?.format === 'NOVEL'))
  const byId = new Map(known.map((m) => [m.id, m]))
  const ask = [...new Set(going.map((p) => p.anilistId).filter((id) => id && !byId.has(id)))]
  if (ask.length) {
    const found = await api(`/api/kinds?${tab}=${ask.join(',')}`).catch(() => null)
    for (const [id, m] of Object.entries(found?.[tab] || {})) byId.set(Number(id), m)
  }
  return going.filter((p) => p.type !== 'manga-novel' && p.type !== 'manga-webnovel' && kind.fits(byId.get(p.anilistId)))
}
// A kind's own rows: Popular, Top rated and New at once, then genre rows as you scroll near them. popular: for the banner.
function kindRowList(tab, kind) {
  const grid = (extra) => kind.hash(extra)
  const query = (extra) => Object.entries(extra).map(([a, b]) => `&${a}=${encodeURIComponent(b)}`).join('')
  const noun = kind.noun
  let type, rows
  if (kind.webnovel) {
    type = 'webnovel'
    const at = (extra) => `/api/webnovels/popular?list=all${query(extra)}`
    rows = [
      [`Popular ${noun}`, at({}), grid({ wsort: 'popular' })],
      ['Recently updated', at({ sort: 'updated' }), grid({ wsort: 'updated' })],
      ['Completed', at({ status: 'Completed' }), grid({ wstatus: 'Completed' })],
      ...KIND_GENRES.webnovel.map(([g, label]) => [label, at({ genre: g }), grid({ wgenre: g })]),
    ]
  } else if (tab === 'movies') {
    type = kind.want.kind === 'shows' ? 'series' : 'movie'
    const at = (extra) => `/api/catalog?type=${type}${query(extra)}`
    rows = [
      [`Popular ${noun}`, at({}), ''],
      [`Top rated ${noun}`, at({ sort: 'rating' }), grid({ sort: 'rating' })],
      [`New ${noun}`, at({ year: THIS_YEAR }), grid({ year: THIS_YEAR })],
      ...KIND_GENRES.movies.map((g) => [g, at({ genre: g }), grid({ genre: g })]),
    ]
  } else {
    type = tab
    const at = (extra) => `/api/${tab}/browse?search=${query(kind.want)}${query(extra)}`
    rows = [
      [`Popular ${noun}`, at({ sort: 'TRENDING_DESC' }), grid({ sort: 'TRENDING_DESC' })],
      [`Top rated ${noun}`, at({ sort: 'SCORE_DESC' }), grid({ sort: 'SCORE_DESC' })],
      [`New ${noun}`, at({ year: THIS_YEAR, sort: 'POPULARITY_DESC' }), grid({ year: THIS_YEAR, sort: 'POPULARITY_DESC' })],
      ...KIND_GENRES[tab].map((g) => [g, at({ genre: g, sort: 'POPULARITY_DESC' }), grid({ genre: g, sort: 'POPULARITY_DESC' })]),
    ]
  }
  return { type, rows }
}
export async function kindRows(tab, kind) {
  const { type, rows } = kindRowList(tab, kind)
  const first = await Promise.all(rows.slice(0, 3).map(([, url]) => api(url).catch(() => [])))
  const popular = type === 'movie' || type === 'series' ? unseen(first[0]) : first[0]
  const top = rows.slice(0, 3).map(([title, , more], i) => shelf(esc(title), i === 0 ? popular : first[i], type, more)).join('')
  const genres = rows.slice(3).map(([title, url, more]) => lazyShelf(title, url, type, more)).join('')
  return { popular, slides: popular.filter((m) => m.background || m.cover).slice(0, 5).map((m) => kindSlide(type, m)), top, genres }
}
// The Web novels pill: what you're reading, the ones you've planned, then the novel site's rows.
async function webNovelHome(params) {
  const kind = pageKind('manga', params)
  const [rows, progress, plan] = await Promise.all([kindRows('manga', kind), api('/api/progress').catch(() => []), loadPlanned()])
  let html = hero(rows.slides.length ? rows.slides : [{ over: 'Manga', title: 'Web novels' }]) + `<div class="content">${kindPills('manga', params)}`
  html += continueRow(unfinished(progress).filter((p) => p.type === 'manga-webnovel'))
  const planned = plan.filter((m) => m.type === 'webnovel')
  if (planned.length) html += `<section class="section"><div class="section-head"><h2>Planning</h2><a class="see-all" href="#/planning?kind=web-novels">See all</a></div><div class="posters">${planned.map((m) => manga.mangaCard(m, { sub: 'Web novel' })).join('')}</div></section>`
  html += rows.top + rows.genres
  if (!rows.popular.length) html += `<p class="empty">Couldn't reach the web novel site. Try again in a little while.</p>`
  return html + '</div>'
}
// Rows that load when you scroll near them (kindHome's genre rows).
function lazyRows() {
  const rows = [...page.querySelectorAll('.lazy-row')]
  if (!rows.length) return
  const ticket = current.ticket
  const observer = new IntersectionObserver((seen) => {
    for (const { isIntersecting, target: row } of seen) {
      if (!isIntersecting) continue
      observer.unobserve(row)
      api(row.dataset.url).catch(() => []).then((list) => {
        if (ticket !== current.ticket || !row.isConnected) return
        const box = document.createElement('div')
        box.innerHTML = shelf(esc(row.dataset.title), list, row.dataset.kind, row.dataset.more)
        const fresh = box.firstElementChild
        if (!fresh) return row.remove()
        row.replaceWith(fresh)
        makeCarousels(fresh.parentElement)
      })
    }
  }, { root: page, rootMargin: '0px 0px 700px 0px' })
  for (const row of rows) observer.observe(row)
}

// ----- Pages -----

// Settings › Updates (server/updates.js): installed copies update themselves from GitHub releases.
function updateSection(u) {
  const head = '<div class="section-head"><h2>Updates</h2></div>'
  if (!u.enabled) {
    return `${head}<div class="setting"><div class="label"><b>Version ${esc(u.version)}</b>
      <span>This copy runs straight from its folder, so your changes are in it at once. Copies installed with the installer update themselves from GitHub releases.</span></div></div>`
  }
  const line = u.ready ? `Version ${esc(u.ready)} is ready. It goes in when you close Kotatsu.`
    : u.available && u.automatic ? `Downloading version ${esc(u.available)}… ${u.progress || 0}%`
      : u.available ? `Version ${esc(u.available)} is out.`
        : u.checking ? 'Looking for a new version…'
          : u.error ? `Couldn't look for updates: ${esc(u.error)}`
            : u.checked ? `You have the newest version (${esc(u.version)}).` : `Version ${esc(u.version)}`
  const button = u.ready ? '<button class="btn small primary" data-action="update-install">Restart and update</button>'
    : u.available && !u.automatic ? '<button class="btn small primary" data-action="update-download">Get it</button>'
      : '<button class="btn small" data-action="update-check">Check now</button>'
  return `${head}<div class="setting"><div class="label"><b>Update automatically</b>
      <span>New versions download in the background and go in the next time Kotatsu closes.</span></div>
      <button class="switch" role="switch" aria-label="Update automatically" aria-checked="${u.automatic}" data-action="update-auto"></button></div>
    <div class="setting"><div class="label"><b>Version ${esc(u.version)}</b><span id="update-line">${line}</span></div><div class="buttons">${button}</div></div>`
}
let updateWatch = null
async function drawUpdates(times = 0) {
  const box = document.getElementById('update-section')
  if (!box) return clearTimeout(updateWatch)
  const u = await api('/api/update').catch(() => null)
  if (!u || !document.getElementById('update-section')) return
  box.innerHTML = updateSection(u)
  clearTimeout(updateWatch)
  // While it's looking or downloading, it keeps itself up to date.
  if ((u.checking || (u.available && u.automatic && !u.ready)) && times < 200) updateWatch = setTimeout(() => drawUpdates(times + 1), 1500)
}

// Settings › Trakt: add your Trakt app, sign in with a code, then it runs by itself.
function traktSection(t) {
  let body
  if (!t.app) {
    body = `<div class="setting"><div class="label" style="flex:1 1 420px"><b>Send the movies and episodes you finish to Trakt</b>
        <span>Trakt needs an app of your own (free): on trakt.tv, Settings › Your API Apps › New Application. Any name; Redirect URI:
        <code>urn:ietf:wg:oauth:2.0:oob</code>. Then paste its Client ID and Client Secret here. Movies you've watched on Trakt count as seen too.</span></div>
        <div class="buttons"><button class="btn small" data-action="external" data-url="https://trakt.tv/oauth/applications/new">Make the app</button>
        <input class="field" name="trakt-id" placeholder="Client ID" aria-label="Trakt Client ID">
        <input class="field" name="trakt-secret" placeholder="Client Secret" aria-label="Trakt Client Secret" type="password">
        <button class="btn small primary" data-action="trakt-app">Connect</button></div></div>`
  } else if (t.login) {
    body = `<div class="setting"><div class="label" style="flex:1 1 420px"><b>On trakt.tv/activate, type <span class="trakt-code">${esc(t.login.code)}</span></b>
        <span>Kotatsu is let in as soon as you've done it (this page updates by itself).</span></div>
        <div class="buttons"><button class="btn small primary" data-action="external" data-url="${esc(t.login.url || 'https://trakt.tv/activate')}">Open trakt.tv/activate</button></div></div>`
  } else if (!t.connected) {
    body = `<div class="setting"><div class="label" style="flex:1 1 420px"><b>Your Trakt app is added</b><span>Sign in to start sending what you watch.</span></div>
        <div class="buttons"><button class="btn small primary" data-action="trakt-login">Sign in</button></div></div>`
  } else {
    body = `<div class="setting"><div class="label" style="flex:1 1 420px"><b>Movies and episodes you finish go to ${t.user ? `${esc(t.user)}'s` : 'your'} Trakt</b>
        <span>${t.problem ? esc(t.problem) : `${t.sent} sent so far · ${t.seenFilms} watched movies from Trakt count as seen`}</span></div>
        <div class="buttons"><button class="btn small" data-action="trakt-sync">Send now</button><button class="btn small" data-action="trakt-signout">Sign out</button></div></div>`
  }
  return `<section class="section"><div class="section-head"><h2>Trakt</h2></div>${body}</section>`
}
// While a Trakt code is showing: Settings is drawn again once you've typed it (or it ran out).
let traktWaiting = null
function waitForTrakt() {
  clearInterval(traktWaiting)
  traktWaiting = setInterval(async () => {
    const t = await api('/api/trakt').catch(() => null)
    if (!t || t.login) return
    clearInterval(traktWaiting)
    if (location.hash.startsWith('#/settings')) show()
    if (t.connected) toast('Signed in to Trakt', 'good')
  }, 3000)
}

// ----- History (the page is in pages.history) -----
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
  if (h.type === 'series') return `${episodeLabel(h.season, h.episode)}${h.episodeName ? ` · ${h.episodeName}` : ''}`
  if (h.type === 'anime') return `Episode ${h.episode}${h.episodeName ? ` · ${h.episodeName}` : ''}`
  if (h.type === 'manga') return `Chapter ${h.episode}`
  if (h.type === 'manga-raw') return `Volume ${h.episode} · Japanese`
  if (h.type === 'manga-novel') return `Volume ${h.episode}${h.episodeName ? ` · ${h.episodeName}` : ''}`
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
function moreHistory() {
  const h = current.history
  const box = document.getElementById('history-days')
  if (!h || !box) return
  const next = h.lines.slice(h.drawn, h.drawn + HISTORY_STEP)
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
  filterHistory()
}
// The search box: lines whose title has the words; days left empty are hidden.
function filterHistory() {
  const words = (document.getElementById('history-search')?.value || '').trim().toLowerCase()
  for (const line of document.querySelectorAll('.history-line')) line.hidden = Boolean(words) && !line.dataset.name.includes(words)
  for (const day of document.querySelectorAll('.history-day')) day.hidden = ![...day.querySelectorAll('.history-line')].some((l) => !l.hidden)
}
document.addEventListener('input', (event) => { if (event.target.id === 'history-search') filterHistory() })

const pages = {
  async home() {
    const [progress, movies, shows, popularAnime, animeHome, forYou, plan] = await Promise.all([
      api('/api/progress'), api('/api/catalog?type=movie'), api('/api/catalog?type=series'), api('/api/anime/browse').catch(() => []),
      api('/api/anime/home').catch(() => null), recommended(['anime', 'movies', 'shows']), loadPlanned(),
      isPhone ? null : goal.load(),
    ])
    const going = unfinished(progress)
    // AniList shows with a new episode waiting, except ones already in Continue watching.
    const upNext = anime.waiting(animeHome?.list, animeHome?.hiddenNext, progress).filter((m) => !going.some((p) => p.id === `al${m.id}`))
    // The banner: what you're watching first, then what's popular.
    let html = hero([...continueSlides(going), ...popularSlides(movies, shows)].slice(0, 6))
    html += '<div class="content">'
    // Home has everything, so it's split up: what you're watching, then what you're reading.
    const watching = going.filter((p) => !String(p.type).startsWith('manga'))
    const reading = going.filter((p) => String(p.type).startsWith('manga'))
    if (watching.length) html += `<section class="section"><div class="section-head"><h2>Continue watching</h2></div>${continueRow(watching)}</section>`
    if (reading.length) html += `<section class="section"><div class="section-head"><h2>Continue reading</h2></div>${continueRow(reading)}</section>`
    if (!isPhone) html += goal.homeHtml()
    if (upNext.length) html += `<section class="section"><div class="section-head"><h2>Up next</h2></div><div class="resume-row">${upNext.slice(0, 6).map((m) => anime.upNextCard(m, animeHome.onDisk)).join('')}</div></section>`
    const animePlan = (animeHome?.list || []).filter((m) => m.list?.status === 'PLANNING').map((m) => ({ ...m, type: 'anime', at: (m.list.updated || 0) * 1000 }))
    html += planningRow([...plan, ...animePlan].sort((a, b) => b.at - a.at))
    // Recommended for you: anime, movies and shows taking turns.
    const mixed = Array.from({ length: 17 }, (_, i) => [forYou.anime[i], forYou.movies[i], forYou.shows[i]]).flat().filter(Boolean)
    html += recommendedRow('Recommended for you', mixed)
    if (popularAnime.length) html += `<section class="section"><div class="section-head"><h2>Popular anime</h2></div><div class="posters">${popularAnime.map((m) => anime.animeCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular movies</h2></div><div class="posters">${unseen(movies).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular shows</h2></div><div class="posters">${unseen(shows).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    return html + '</div>'
  },

  async movies(params = new URLSearchParams()) {
    // Movies or Shows picked: the same page with that one only, and its own Popular and genre rows.
    const kind = pageKind('movies', params)
    const fits = kind ? kind.fits : () => true
    const [progress, jobs, movies, shows, found, forYou, plan, discover, rows] = await Promise.all([
      api('/api/progress'), api('/api/jobs'), api('/api/catalog?type=movie'), api('/api/catalog?type=series'), api('/api/local').catch(() => []),
      recommended(['movies', 'shows']), loadPlanned(), discoverRows('film', kind), kind ? kindRows('movies', kind) : null,
    ])
    const going = unfinished(progress).filter((p) => (p.type === 'movie' || p.type === 'series') && fits(p))
    // One poster per title you've downloaded, even if several episodes are saved.
    const saved = new Map()
    for (const j of jobs) if (j.mode === 'download' && j.done && (j.kind === 'movie' || j.kind === 'series') && j.meta?.id && !saved.has(j.meta.id)) saved.set(j.meta.id, j.meta)
    for (const m of found) if (!saved.has(m.id)) saved.set(m.id, m)
    if (kind) for (const [id, m] of saved) if (m.type && !fits(m)) saved.delete(id)
    const banner = rows ? rows.slides : popularSlides(movies, shows)
    let html = hero([...continueSlides(going), ...banner].slice(0, 6)) + `<div class="content">${kindPills('movies', params)}`
    html += continueRow(going)
    html += planningRow(plan.filter(isScreen).filter(fits))
    if (saved.size) {
      html += `<section class="section"><div class="section-head"><h2>On your PC <span class="count">${saved.size}</span></h2></div>
        <div class="posters">${[...saved.values()].map((m) => posterCard(m, { tag: 'On your PC', extra: deleteButton(m.type, m) })).join('')}</div></section>`
    }
    if (!kind || kind.want.kind === 'movies') html += recommendedRow('Recommended movies', forYou.movies)
    if (!kind || kind.want.kind === 'shows') html += recommendedRow('Recommended shows', forYou.shows)
    html += discoverHtml('film', discover, 'top')
    if (rows) return html + rows.top + rows.genres + '</div>'
    html += `<section class="section"><div class="section-head"><h2>Popular movies</h2></div><div class="posters">${unseen(movies).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular shows</h2></div><div class="posters">${unseen(shows).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    html += discoverHtml('film', discover, 'genres')
    return html + '</div>'
  },

  async anime(params, rest) {
    return rest[0] ? anime.animeTitle(params, rest) : anime.animePage(params)
  },

  async manga(params, rest) {
    return rest[0] ? manga.mangaTitle(params, rest) : manga.mangaPage(params)
  },

  async title(params, [type, id]) {
    const [meta, progress] = await Promise.all([api(`/api/meta?type=${type}&id=${id}`), api('/api/progress')])
    current.meta = meta
    // Rotten Tomatoes and Metacritic arrive a moment later, from OMDb.
    api(`/api/ratings?id=${id}&type=${type}&name=${encodeURIComponent(meta.name)}&year=${encodeURIComponent(meta.year || '')}`).then((r) => {
      const box = document.getElementById('ratings')
      if (!box || current.meta?.id !== id) return
      const url = r.rottenTomatoesUrl || `https://www.rottentomatoes.com/search?search=${encodeURIComponent(meta.name)}`
      box.innerHTML = (r.rottenTomatoes ? `<span class="chip rt link" data-action="external" data-url="${esc(url)}" title="Rotten Tomatoes critics (Tomatometer)">🍅 ${esc(r.rottenTomatoes)}</span>` : '')
        + (r.audience ? `<span class="chip rt link" data-action="external" data-url="${esc(url)}" title="Rotten Tomatoes audience (Popcornmeter)">🍿 ${esc(r.audience)}</span>` : '')
        + (r.metacritic ? `<span class="chip">Metacritic ${esc(r.metacritic)}</span>` : '')
    }).catch(() => {})
    current.progress = progress.find((p) => p.id === id) || null
    const chips = [...(meta.rating ? [`<span class="chip score">★ ${esc(meta.rating)}</span>`] : []), '<span id="ratings" style="display:contents"></span>',
      ...[type === 'series' ? 'Show' : 'Movie', meta.year, meta.runtime, ...meta.genres.slice(0, 3)].filter(Boolean).map((c) => `<span class="chip">${esc(c)}</span>`)]
    let html = hero([{ background: meta.background, title: meta.name }], { short: true })
    html += `<div class="content"><div class="title-top">
      <div class="cover" ${bg(meta.poster)}></div>
      <div class="head">
        ${meta.logo ? `<img class="logo-img" src="${esc(meta.logo)}" alt="${esc(meta.name)}" onerror="this.replaceWith(Object.assign(document.createElement('h1'),{textContent:this.alt}))">` : `<h1>${esc(meta.name)}</h1>`}
        <div class="chips" style="display:flex;flex-wrap:wrap;gap:8px">${chips.join('')}</div>
      </div>
      ${trailerFrame(meta.trailer)}
    </div>
    <div class="title-head">
      <p class="description">${esc(meta.description)}</p>${(meta.description || '').length > 240 ? '<button class="more-btn" data-action="more">More</button>' : ''}
      ${meta.cast.length ? `<div class="people">Starring ${esc(meta.cast.join(', '))}${meta.director.length ? ` · Directed by ${esc(meta.director.join(', '))}` : ''}</div>` : ''}
    </div>`
    // Head start for whatever you'd most likely play next (only meets the people sharing it; nothing is downloaded).
    const warmFor = (videoId) => {
      if (meta.onPC?.includes(videoId)) return
      const p = current.progress
      const body = p?.videoId === videoId && p.stream ? { stream: p.stream } : { type, id: videoId }
      api('/api/warm', body).catch(() => {})
    }
    if (type === 'movie') warmFor(id)
    else {
      const p = current.progress
      const list = meta.episodes
      const at = p ? list.findIndex((e) => e.id === p.videoId) : -1
      const nextEp = at < 0 ? list[0] : p.finished ? list[at + 1] : list[at]
      if (nextEp) warmFor(nextEp.id)
    }
    if (type === 'movie') {
      const p = current.progress
      const resume = p && !p.finished && p.position > 30
      html += `<div class="buttons">
        <button class="btn primary" data-action="play" data-video="${esc(id)}">${icons.play}${resume ? `Resume from ${clock(p.position)}` : 'Play'}</button>
        ${meta.onPC?.includes(id) ? '<span class="btn" aria-disabled="true">On your PC</span>' : `<button class="btn" data-action="download" data-video="${esc(id)}">${icons.download}Download</button>`}
        <button class="btn" data-action="sources" data-video="${esc(id)}">Choose source</button>
        ${meta.seen ? '' : planBig(meta)}
        <button class="btn seen-btn" data-action="seen" data-id="${esc(id)}" data-seen="${Boolean(meta.seen)}" aria-pressed="${Boolean(meta.seen)}">${icons.seen}<span>${meta.seen ? 'Seen' : 'Mark as seen'}</span></button>
        <button class="btn" data-action="external" data-url="https://letterboxd.com/imdb/${esc(id)}/">Letterboxd</button>
      </div>`
    } else {
      const seasons = [...new Set(meta.episodes.map((e) => e.season))]
      const p = current.progress
      const season = Number(params.get('season')) || (p?.season) || seasons[0] || 1
      current.season = season
      html += `<div class="seasons" role="tablist">${seasons.map((s) => `<button role="tab" aria-selected="${s === season}" class="${s === season ? 'on' : ''}" data-action="season" data-season="${s}">Season ${s}</button>`).join('')}</div>`
      html += `<div class="buttons">${p ? '' : planBig(meta).replace('class="btn ', 'class="btn small ')}<button class="btn small" data-action="download-season" data-season="${season}">${icons.download}Download season ${season}</button></div>`
      const inSeason = meta.episodes.filter((e) => e.season === season)
      html += inSeason.length > 26 ? `<div class="chapter-grid">${inSeason.map((e) => episodeTile(e, p)).join('')}</div>` : `<div class="episodes">${inSeason.map((e) => episodeCard(e, p)).join('')}</div>`
    }
    return html + '</div>'
  },


  // Planning, one click from anywhere: every movie and show you bookmarked, and your AniList Planning lists of anime
  // and manga, newest first, each kind in its own row (or grid, when one kind is picked).
  async planning(params) {
    const [plan, animeHome, mangaHome] = await Promise.all([
      loadPlanned(), api('/api/anime/home').catch(() => null), api('/api/manga/home').catch(() => null),
    ])
    const at = (m) => (m.list?.updated || 0) * 1000
    const animePlan = (animeHome?.list || []).filter((m) => m.list?.status === 'PLANNING').sort((a, b) => at(b) - at(a))
    const mangaPlan = (mangaHome?.list || []).filter((m) => m.list?.status === 'PLANNING').sort((a, b) => at(b) - at(a))
    // One section for each kind you have something planned in: Movies, Shows, Anime, then the Manga tab's kinds
    // (manga, manhwa, manhua, webtoons, light novels, web novels). Web novels are on your PC's Planning, not AniList.
    const unplan = (card, m, kind) => `<div class="removable">${card}<button class="forget" data-action="unplan" data-kind="${kind}" data-id="${esc(m.id)}" data-name="${esc(m.name)}"${kind === 'screen' ? ` data-item="${planItem(m)}"` : ''}
      aria-label="Remove ${esc(m.name)} from Planning" title="${kind === 'screen' ? 'Remove from Planning' : 'Remove from Planning and your AniList'}">${icons.close}</button></div>`
    const screenCard = (m) => unplan(posterCard(m, { sub: m.year }), m, 'screen')
    const mangaPlanCard = (m) => (m.type === 'webnovel' ? unplan(manga.mangaCard(m, { sub: 'Web novel' }), m, 'screen') : unplan(manga.mangaCard(m, { sub: mangaSub(m) }), m, 'anilist'))
    const allManga = [...plan.filter((m) => m.type === 'webnovel'), ...mangaPlan]
    const sections = [
      ['movies', 'Movies', plan.filter((m) => m.type === 'movie'), screenCard],
      ['shows', 'Shows', plan.filter((m) => m.type === 'series'), screenCard],
      ['anime', 'Anime', animePlan, (m) => unplan(anime.animeCard(m, { sub: animeSub(m) }), m, 'anilist')],
      ...['Manga', 'Manhwa', 'Manhua', 'Webtoons', 'Light novels', 'Web novels'].map((name) => [name.toLowerCase().replace(' ', '-'), name, allManga.filter((m) => mangaKindOf(m) === name), mangaPlanCard]),
    ].filter(([, , items]) => items.length)
    const show = sections.some(([k]) => k === params.get('kind')) ? params.get('kind') : 'all'
    const total = plan.length + animePlan.length + mangaPlan.length
    let html = `<div class="content planning-page"><h1 class="page-title">Planning</h1>
      <div class="seasons" role="tablist">${[['all', 'Everything', total], ...sections.map(([k, label, items]) => [k, label, items.length])].map(([k, label, n]) => `<a role="tab" aria-selected="${k === show}" class="pill ${k === show ? 'on' : ''}" href="#/planning${k === 'all' ? '' : `?kind=${k}`}">${label} <small>${n}</small></a>`).join('')}</div>`
    // Everything: a sliding row for each kind, like the rest of the app. One kind picked: all of it as a grid.
    // An × on each card takes it off Planning (anime and manga: off your AniList list too).
    for (const [k, title, items, card] of sections) {
      if (show !== 'all' && show !== k) continue
      html += `<section class="section${show === 'all' ? '' : ' grid-section'}"><div class="section-head"><h2>${title} <span class="count">${items.length}</span></h2></div><div class="posters">${items.map(card).join('')}</div></section>`
    }
    if (!plan.length && !animePlan.length && !mangaPlan.length) html += '<p class="empty">Nothing planned yet. The bookmark on a poster, or on a title’s page, adds it here (anime and manga come from your AniList Planning list).</p>'
    return html + '</div>'
  },

  // Everything you've watched and read lately, one line per episode, film or chapter, by day (server/history.js).
  async history(params) {
    const [lines, progress] = await Promise.all([api('/api/history'), api('/api/progress').catch(() => [])])
    const kinds = [['all', 'Everything', () => true], ['movies', 'Movies', (h) => h.type === 'movie'], ['shows', 'Shows', (h) => h.type === 'series'],
      ['anime', 'Anime', (h) => h.type === 'anime'], ['manga', 'Manga', (h) => h.type === 'manga' || h.type === 'manga-raw'],
      ['light-novels', 'Light novels', (h) => h.type === 'manga-novel'], ['web-novels', 'Web novels', (h) => h.type === 'manga-webnovel']]
    const present = kinds.filter(([k, , fits]) => k === 'all' || lines.some(fits))
    const show = present.find(([k]) => k === params.get('kind')) || present[0]
    const shown = lines.filter(show[2])
    // Where you are in each title now: its newest line gets Resume (older ones open the title's page).
    const now = new Map(progress.map((p) => [p.id, p]))
    current.history = { lines: shown, now, drawn: 0 }
    let html = `<div class="content history-page"><div class="page-head"><h1 class="page-title">History</h1>
      ${lines.length ? '<button class="btn small" data-action="history-clear">Clear history</button>' : ''}</div>`
    if (!lines.length) return `${html}<p class="empty">Nothing yet. Every episode, film and chapter you watch or read shows up here, newest first.</p></div>`
    html += `<div class="history-bar"><div class="seasons" role="tablist">${present.map(([k, label, fits]) => `<a role="tab" aria-selected="${k === show[0]}" class="pill ${k === show[0] ? 'on' : ''}" href="#/history${k === 'all' ? '' : `?kind=${k}`}">${label} <small>${lines.filter(fits).length}</small></a>`).join('')}</div>
      <label class="history-search">${icons.search}<input id="history-search" placeholder="Search your history" aria-label="Search your history" autocomplete="off" spellcheck="false"></label></div>
      <div id="history-days" class="history-days"></div><div class="history-more"></div></div>`
    setTimeout(() => moreHistory(), 0)
    return html
  },

  async downloads() {
    const jobs = (await api('/api/jobs')).filter((j) => j.mode === 'download')
    return `<div class="content"><h1 class="page-title">Downloads</h1>
      <div class="sources" id="download-list">${downloadList(jobs)}</div></div>`
  },

  async settings() {
    const s = await api('/api/settings')
    // The phone app: its own Kotatsu, linked with the one on your PC. PC-only settings are left out.
    const app = s.phoneApp
    const [miner, al, phone, pc] = await Promise.all([app ? null : api('/api/miner'), api('/api/anilist/account'), app ? null : api('/api/phone').catch(() => null), app ? api('/api/pc').catch(() => null) : null])
    const folder = (kind, label) => `<div class="setting"><div class="label"><b>${label}</b><span>${esc(s.folders[kind])}</span></div>
      ${app ? '' : `<button class="btn small" data-action="folder" data-kind="${kind}">Change</button>`}</div>`
    const anilistBox = al.loggedIn
      ? `<div class="setting"><div class="label" style="flex-direction:row;align-items:center;gap:14px">
          ${al.avatar ? `<img src="${esc(al.avatar)}" alt="" style="width:44px;height:44px;border-radius:50%">` : ''}<b>Logged in as ${esc(al.name)}</b></div>
          <button class="btn small" data-action="anilist-logout">Log out</button></div>`
      : `<div class="setting"><div class="label"><b>Not logged in</b></div>
          <div class="buttons">${al.seanime ? '<button class="btn small primary" data-action="anilist-seanime">Use my Seanime login</button>' : ''}
          <button class="btn small" data-action="anilist-login">Log in with AniList</button></div></div>
        <div class="setting" id="anilist-client" hidden><div class="label" style="flex:1 1 420px">
          <b>Kotatsu needs its own AniList app ID (once)</b>
          <span>On AniList: Settings › Developer › Create New Client. Name it Kotatsu, set the Redirect URL to <b>https://anilist.co/api/v2/oauth/pin</b>, save, then paste the Client ID here.</span></div>
          <div class="buttons"><button class="btn small" data-action="external" data-url="https://anilist.co/settings/developer">Open AniList</button>
          <input class="field" name="client-id" inputmode="numeric" placeholder="Client ID" aria-label="AniList Client ID" value="${esc(al.clientId || '')}">
          <button class="btn small primary" data-action="anilist-login-id">Log in</button></div></div>`
    return `<div class="content"><h1 class="page-title">Settings</h1>
      ${app ? `<section class="section" id="pc-section">${pcSection(pc)}</section>` : ''}
      <section class="section"><div class="section-head"><h2>AniList</h2></div>${anilistBox}</section>
      ${app ? '' : `<section class="section"><div class="section-head"><h2>Anime on your PC</h2></div>
        <div class="setting"><div class="label"><b>${al.libraryEpisodes} episode${al.libraryEpisodes === 1 ? '' : 's'} on your PC</b></div>
          ${al.seanime ? '<button class="btn small" data-action="seanime-import">Bring in episodes from Seanime</button>' : ''}</div></section>`}
      <section class="section"><div class="section-head"><h2>Subtitles for movies and shows</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.subdlKey ? 'Subtitles come from OpenSubtitles and SubDL, using your key' : 'Subtitles come from OpenSubtitles'}</b>
          <span>Kotatsu lines them up with the dialogue by itself, and picks the one that fits best. ${s.subdlKey ? '' : 'A free SubDL key adds many more to choose from: make an account at subdl.com, open API in your account, and paste the key here.'}</span></div>
          <div class="buttons">${s.subdlKey ? '' : '<button class="btn small" data-action="external" data-url="https://subdl.com/panel/api">Open SubDL</button>'}
          <input class="field" name="subdl-key" placeholder="${s.subdlKey ? 'Key saved' : 'SubDL key'}" aria-label="SubDL key">
          <button class="btn small primary" data-action="subdl-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Japanese subtitles for anime</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>Japanese subtitles come from Jimaku${s.jimakuKey ? ', using your key' : ''}</b>
          <span>${s.jimakuKey ? 'Anime pages show which episodes have them; every episode gets them in the player.' : 'No key needed. A free Jimaku key is optional: make an account at jimaku.cc and paste the API key from your account page here.'}</span></div>
          <div class="buttons">${s.jimakuKey ? '' : '<button class="btn small" data-action="external" data-url="https://jimaku.cc/login">Open Jimaku</button>'}
          <input class="field" name="jimaku-key" placeholder="${s.jimakuKey ? 'Key saved' : 'Jimaku key'}" aria-label="Jimaku key">
          <button class="btn small primary" data-action="jimaku-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Letterboxd</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.letterboxd?.user ? `Movies you've seen come from ${esc(s.letterboxd.user)}'s Letterboxd` : 'Add your Letterboxd name to mark the movies you\'ve seen'}</b>
          <span>${s.letterboxd?.problem ? esc(s.letterboxd.problem) : `${s.letterboxd?.films || 0} films`}</span></div>
          <div class="buttons"><input class="field" name="letterboxd" placeholder="${s.letterboxd?.user ? 'Letterboxd name saved' : 'Letterboxd name'}" aria-label="Letterboxd name">
          <button class="btn small primary" data-action="letterboxd-save">Save</button></div></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.letterboxd?.exported ? 'Your Letterboxd export is in' : 'Bring in every film you\'ve logged'}</b>
          <span>On Letterboxd: Settings › Data › Export your data. Kotatsu picks the file up from Downloads by itself, or add it here.</span></div>
          <div class="buttons"><button class="btn small" data-action="external" data-url="https://letterboxd.com/settings/data/">Open Letterboxd</button>
          <button class="btn small" data-action="letterboxd-file">Add export</button><input type="file" name="letterboxd-file" accept=".zip,.csv" hidden></div></div></section>
      ${traktSection(s.trakt || {})}
      <section class="section"><div class="section-head"><h2>Recommended movies and shows</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.tmdbKey ? 'Recommended movies and shows are on' : 'Add a free TMDB key for recommended movies and shows'}</b>
          ${s.tmdbKey ? '' : '<span>Make an account at themoviedb.org, then Settings › API › create an API key, and paste it here. Recommended anime and manga come from your AniList and need nothing.</span>'}</div>
          <div class="buttons">${s.tmdbKey ? '' : '<button class="btn small" data-action="external" data-url="https://www.themoviedb.org/settings/api">Get a key</button>'}
          <input class="field" name="tmdb-key" placeholder="${s.tmdbKey ? 'Key saved' : 'TMDB key'}" aria-label="TMDB key">
          <button class="btn small primary" data-action="tmdb-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Metacritic scores</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.omdbKey ? 'Metacritic scores are on' : 'Add a free OMDb key to show Metacritic scores'}</b>
          ${s.omdbKey ? '' : '<span>Get one at omdbapi.com (free, sent by email), then paste it here.</span>'}</div>
          <div class="buttons">${s.omdbKey ? '' : '<button class="btn small" data-action="external" data-url="https://www.omdbapi.com/apikey.aspx">Get a key</button>'}
          <input class="field" name="omdb-key" placeholder="${s.omdbKey ? 'Key saved' : 'OMDb key'}" aria-label="OMDb key">
          <button class="btn small primary" data-action="omdb-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>${app ? 'Downloads on this phone' : 'Download folders'}</h2></div>
        ${folder('anime', 'Anime')}${folder('movies', 'Movies &amp; Shows')}${folder('manga', 'Manga')}</section>
      <section class="section"><div class="section-head"><h2>Quality</h2></div>
        <div class="setting"><div class="label"><b>What Play picks</b></div>
          <div class="seasons" role="radiogroup" aria-label="What Play picks">${[['1080', '1080p'], ['4k', '4K'], ['720', '720p'], ['small', 'Smallest file']].map(([q, label]) =>
            `<button role="radio" aria-checked="${s.quality === q}" class="${s.quality === q ? 'on' : ''}" data-action="quality" data-q="${q}">${label}</button>`).join('')}</div></div></section>
      ${app ? '' : '<section class="section" id="update-section"><div class="section-head"><h2>Updates</h2></div></section>'}
      <section class="section"><div class="section-head"><h2>Problems</h2></div>
        <div class="setting"><div class="label"><b>Something not working?</b>
          <span>Kotatsu keeps a log of what went wrong. Copy it and send it to whoever gave you Kotatsu, so they can fix it.</span></div>
          <button class="btn small primary" data-action="log-copy">Copy the log</button>
          ${app ? '' : '<button class="btn small" data-action="log-show">Show the file</button>'}</div></section>
      <section class="section"><div class="section-head"><h2>Titles</h2></div>
        <div class="setting"><div class="label"><b>Show titles in English</b>
          <span>Anime and manga use their English name when they have one (Kimetsu no Yaiba shows as Demon Slayer).</span></div>
          <button class="switch" role="switch" aria-label="Show titles in English" aria-checked="${Boolean(s.englishTitles)}" data-action="english-titles"></button></div></section>
      <section class="section"><div class="section-head"><h2>Torrents</h2></div>
        <div class="setting"><div class="label"><b>Keep sharing finished downloads</b></div>
          <button class="switch" role="switch" aria-label="Keep sharing finished downloads" aria-checked="${s.keepSeeding}" data-action="seeding"></button></div></section>
      ${app ? '' : `<section class="section"><div class="section-head"><h2>Discord</h2></div>
        <div class="setting"><div class="label"><b>Show what you're watching or reading on Discord</b>
          <span>${s.discord.appId ? (s.discord.on ? '<span id="discord-state">Checking Discord…</span>' : 'Off. Turn it on with the Discord button in the side bar.') : 'Set up once below, then use the Discord button in the side bar to turn it on or off.'}</span></div></div>
        <div class="setting" id="discord-app"><div class="label" style="flex:1 1 420px">
          <b>${s.discord.appId ? 'Application ID' : 'Discord needs an Application ID for Kotatsu (once)'}</b>
          <span>On Discord's developer site: New Application, name it Kotatsu, then copy the Application ID from General Information and paste it here.</span></div>
          <div class="buttons"><button class="btn small" data-action="external" data-url="https://discord.com/developers/applications">Open Discord developers</button>
          <input class="field" name="discord-app" inputmode="numeric" placeholder="Application ID" aria-label="Discord Application ID" value="${esc(s.discord.appId)}">
          <button class="btn small primary" data-action="discord-save">Save</button></div></div></section>`}
      <section class="section"><div class="section-head"><h2>Storage</h2></div>
        <div class="setting"><div class="label"><b>After you finish a download</b><span>${app ? 'Everything you finish on this phone is deleted: episodes and movies when you close the player, chapters when you move on to the next one, Japanese volumes after their last chapter.' : 'Everything you finish goes to the Recycle Bin, downloaded or from your own folders: episodes and movies when you close the player, chapters when you move on to the next one, Japanese volumes after their last chapter.'}</span></div>
          <div class="seasons" role="radiogroup" aria-label="After you finish a download">${[['keep', 'Keep it'], ['delete', 'Delete it']].map(([v, label]) =>
            `<button role="radio" aria-checked="${s.afterFinish === v}" class="${s.afterFinish === v ? 'on' : ''}" data-action="after-finish" data-v="${v}">${label}</button>`).join('')}</div></div>
        <div class="setting"><div class="label"><b>Cache</b><span id="cache-size">Working it out…</span></div>
          <button class="btn small" data-action="clear-cache">Clear cache</button></div></section>
      ${app ? '' : `<section class="section"><div class="section-head"><h2>Anki Card Miner</h2></div>
        <div class="setting"><div class="label"><b><span class="dot ${miner.connected ? 'on' : ''}"></span>${miner.connected ? 'Connected' : 'Not open'}</b></div></div>
        ${isPhone ? '' : `<div class="setting"><div class="label"><b>Japanese words</b></div>
          <button class="switch" role="switch" aria-label="Japanese words" aria-checked="${s.japaneseWords}" data-action="japanese-words"></button></div>`}</section>`}
      ${isPhone ? '' : `<section class="section" id="running-section">${runningSection(s)}</section>`}
      ${isPhone ? '' : `<section class="section" id="screen-section">${screenSection(s)}</section>`}
      ${phone && !isPhone ? `<section class="section" id="phone-section">${phoneSection(phone)}</section>` : ''}
      ${app ? '' : `<section class="section" id="cloud-section">${cloudSection(s.cloud)}</section>`}
    </div>`
  },
}

// Settings › Your PC (the phone app): link with Kotatsu on your PC, and how it's going.
function pcSection(p) {
  if (!p) return ''
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return !t ? 'not yet' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago` }
  const waiting = p.lines + p.bubbles
  const appUpdate = p.update?.apk?.versionCode && window.KotatsuPhone?.appVersion && p.update.apk.versionCode > window.KotatsuPhone.appVersion()
  return `<div class="section-head"><h2>Your PC</h2></div>
    ${p.linked ? `<div class="setting"><div class="label"><b>Linked with Kotatsu on your PC</b>
        <span>${p.cloud ? `Synced through your cloud, so it keeps up even when your PC is off · last swapped ${ago(p.lastSync)}` : `last swapped ${ago(p.lastSync)}`}${waiting ? ` · ${waiting} saved line${waiting === 1 ? '' : 's'} waiting for your PC` : ''}</span>
        <span>Your PC on Wi-Fi (${esc(p.address)}): last reached ${ago(p.lanSync ?? p.lastSync)}</span>${p.problem ? `<span>${esc(p.problem)}</span>` : ''}</div>
        <div class="buttons"><button class="btn small" data-action="pc-sync">Sync now</button><button class="btn small" data-action="pc-unlink">Unlink</button></div></div>
      ${p.update?.ready ? '<div class="setting"><div class="label"><b>A newer Kotatsu came from your PC</b><span>It switches over by itself next time you leave the app.</span></div></div>' : ''}
      ${appUpdate ? `<div class="setting"><div class="label"><b>Your PC has a newer version of this app</b></div><button class="btn small primary" data-action="pc-app-update" data-pc="http://${esc(p.address)}">Update the app</button></div>` : ''}`
    : `<div class="setting"><div class="label" style="flex:1 1 100%"><b>Link with Kotatsu on your PC</b>
        <span>Then the two swap where you are in everything whenever this phone is on your home Wi-Fi, this phone uses your PC's logins, lines and bubbles you save go to your PC's Anki Card Miner, and Kotatsu updates itself from your PC. On your PC: Settings › Phone, switch it on.</span></div>
        <div class="buttons"><button class="btn small primary" data-action="pc-scan">Scan the code</button></div>
        <div class="buttons"><input class="field" name="pc-address" inputmode="url" placeholder="Address, like 192.168.1.20:8787" aria-label="Your PC's address"><input class="field" name="pc-digits" inputmode="numeric" maxlength="6" placeholder="6-digit code" aria-label="6-digit code"><button class="btn small" data-action="pc-link">Link</button></div></div>`}`
}

// Settings › Cloud sync (PC): the mailbox in your own Supabase that keeps the phone and this PC in step, even when only
// one of them is on. Set up by itself when Kaizen's Supabase is found; otherwise from here.
function cloudSection(c) {
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return !t ? 'not yet' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
  return `<div class="section-head"><h2>Cloud sync</h2></div>
    ${c?.on ? `<div class="setting"><div class="label"><b>On, through your Supabase</b><span>Encrypted, with a key only your devices have. Your phone and this PC stay in step even when only one of them is on · last ${ago(c.lastOk)}${c.problem ? ` · ${esc(c.problem)}` : ''}</span></div></div>`
    : `<div class="setting"><div class="label" style="flex:1 1 100%"><b>Off</b><span>Paste your Supabase Project URL and publishable key (the project needs Kaizen's kaizen_sync table).</span></div>
        <div class="buttons"><input class="field" name="cloud-url" placeholder="Project URL" aria-label="Supabase Project URL"><input class="field" name="cloud-key" placeholder="Publishable key" aria-label="Supabase publishable key"><button class="btn small primary" data-action="cloud-save">Save</button></div></div>`}`
}

// Settings › When you close Kotatsu.
function runningSection(s) {
  return `<div class="section-head"><h2>When you close Kotatsu</h2></div>
    <div class="setting"><div class="label"><b>Keep running in the tray</b></div>
      <button class="switch" role="switch" aria-label="Keep running in the tray" aria-checked="${s.background}" data-action="running" data-key="background"></button></div>
    <div class="setting"><div class="label"><b>Start with Windows</b></div>
      <button class="switch" role="switch" aria-label="Start with Windows" aria-checked="${s.startWithWindows}" data-action="running" data-key="startWithWindows"></button></div>`
}

// Settings › Watching on a second screen (main-display.js).
function screenSection(s) {
  return `<div class="section-head"><h2>Watching on a second screen</h2></div>
    <div class="setting"><div class="label"><b>Make it the main screen while watching</b>
      <span>Keeps video smooth on a TV or monitor with a different refresh rate. Turn it off if you play games on your other screen, as full-screen games follow the main screen.</span></div>
      <button class="switch" role="switch" aria-label="Make it the main screen while watching" aria-checked="${s.switchMainScreen}" data-action="main-screen"></button></div>`
}

// Settings › Phone: the switch, and (when it's on) the code a phone scans to link itself.
function phoneSection(p) {
  return `<div class="section-head"><h2>Phone</h2></div>
    <div class="setting"><div class="label" style="flex:1 1 420px"><b>Link the Kotatsu phone app</b>
      <span>${p.problem ? esc(p.problem) : "The phone app works on its own, anywhere. When it's on your home Wi-Fi with Kotatsu open here, the two swap where you are in everything, the phone uses this PC's logins, lines and bubbles saved on the phone go to Anki Card Miner, and the app updates itself from here."}</span></div>
      <button class="switch" role="switch" aria-label="Link the Kotatsu phone app" aria-checked="${p.on}" data-action="phone-on"></button></div>
    ${p.qr ? `<div class="setting phone-link"><div class="qr">${p.qr}</div>
      <div class="label" style="flex:1 1 320px"><b>Scan this in the phone app</b>
        <span>In the app: Settings › Your PC › Scan the code.${p.hasApp ? " No app yet? Scan this with your phone's camera: it opens Kotatsu in the browser, with a button to get the app." : ''}</span>
        <span>Or type this in the app: <b class="mono">${esc(p.address)}:${p.port}</b> and the code <b class="mono">${esc(p.digits)}</b></span></div>
      <button class="btn small" data-action="phone-unlink">Unlink every phone</button></div>` : ''}`
}

// A long season: small numbered tiles (click to play), like anime and manga chapters.
function episodeTile(e, p) {
  const watching = p && p.season === e.season && p.episode === e.episode && !p.finished
  const done = p && (p.season > e.season || (p.season === e.season && (p.episode > e.episode || (p.episode === e.episode && p.finished))))
  const next = p ? (p.finished ? p.next?.videoId === e.id : watching) : e.episode === 1
  const local = current.meta?.onPC?.includes(e.id)
  return `<button class="ch-tile ${done ? 'seen' : ''} ${next ? 'next' : ''}" data-action="play" data-video="${esc(e.id)}" title="Episode ${e.episode}${e.name ? ` · ${esc(e.name)}` : ''}${done ? ' · Watched' : ''}"><b>${e.episode}</b>${local ? '<i class="on-pc" aria-hidden="true"></i>' : ''}</button>`
}

// Episodes whose picture isn't there (new shows, ones not out yet) get another one: /api/still.
function fillStills(page) {
  for (const el of page.querySelectorAll('.episode .shot[data-still]')) {
    const other = () => { el.style.backgroundImage = `url('${el.dataset.still}')` }
    if (!el.dataset.thumb) { other(); continue }
    const probe = new Image()
    probe.onerror = other
    probe.src = el.dataset.thumb
  }
}

function episodeCard(e, p) {
  const watching = p && p.season === e.season && p.episode === e.episode && !p.finished
  const done = p && (p.season > e.season || (p.season === e.season && (p.episode > e.episode || (p.episode === e.episode && p.finished))))
  const local = current.meta?.onPC?.includes(e.id)
  return `<div class="episode ${done ? 'seen' : ''}">
    <button class="shot" ${bg(e.thumbnail)} data-thumb="${esc(e.thumbnail || '')}" data-still="/api/still/${esc(current.meta?.id || '')}/${e.season}/${e.episode}" data-action="sources" data-video="${esc(e.id)}" aria-label="Choose a source for episode ${e.episode}">
      <span class="num-badge">${e.episode}</span>
      ${done ? '<span class="watched">Watched</span>' : local ? '<span class="watched saved">On your PC</span>' : ''}
      ${watching ? `<div class="bar"><i style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i></div>` : ''}
    </button>
    <div class="num">Episode ${e.episode} <span>- ${esc(e.name)}</span></div>
    ${e.overview ? `<p>${esc(e.overview)}</p>` : ''}
    <div class="buttons">
      <button class="btn small primary" data-action="play" data-video="${esc(e.id)}">${icons.play}${watching ? `Resume ${clock(p.position)}` : 'Play'}</button>
      ${local ? '<span class="btn small" aria-disabled="true">On your PC</span>' : `<button class="btn small" data-action="download" data-video="${esc(e.id)}">${icons.download}Download</button>`}
      <button class="btn small" data-action="sources" data-video="${esc(e.id)}">Choose source</button>
    </div>
  </div>`
}

// ----- Downloads, grouped: a season's episodes, a manga's chapters or a manga's Japanese volumes are one row -----
const openGroups = new Set() // groups you've opened stay open while the list updates

function groupOf(j) {
  const m = j.meta || {}
  if (m.japanese && m.type?.startsWith('manga-raw')) return { key: `raw:${m.anilistId}`, name: `${m.name} · Japanese volumes`, unit: 'volume' }
  if (m.type === 'manga-novel') return { key: `novel:${m.anilistId}`, name: `${m.name} · Light novel`, unit: 'volume' }
  if (j.kind === 'manga') return { key: `manga:${m.libraryKey || m.anilistId}`, name: `${m.name}${m.japanese ? ' · Japanese' : ''}`, unit: 'chapter' }
  if (m.season != null && m.id) return { key: `series:${m.id}:${m.season}`, name: `${m.name} · Season ${m.season}`, unit: 'episode' }
  if (j.kind === 'anime' && m.anilistId && m.episode != null) return { key: `anime:${m.anilistId}`, name: m.name, unit: 'episode' }
  return null
}

function downloadList(jobs) {
  if (!jobs.length) return '<p class="empty">Nothing downloaded yet.</p>'
  const order = (a, b) => Number(a.done) - Number(b.done) || b.added - a.added
  const groups = new Map()
  const singles = []
  for (const j of jobs) {
    const g = groupOf(j)
    if (!g) { singles.push(j); continue }
    if (!groups.has(g.key)) groups.set(g.key, { ...g, jobs: [] })
    groups.get(g.key).jobs.push(j)
  }
  const items = [...singles.map((j) => ({ one: j, done: j.done, added: j.added }))]
  for (const g of groups.values()) {
    if (g.jobs.length === 1) items.push({ one: g.jobs[0], done: g.jobs[0].done, added: g.jobs[0].added })
    else items.push({ group: g, done: g.jobs.every((j) => j.done), added: Math.max(...g.jobs.map((j) => j.added)) })
  }
  return items.sort(order).map((it) => (it.one ? downloadRow(it.one) : groupRow(it.group))).join('')
}

function groupRow(g) {
  const jobs = [...g.jobs].sort((a, b) => (a.meta?.episode ?? a.meta?.chapter ?? a.meta?.volume ?? 0) - (b.meta?.episode ?? b.meta?.chapter ?? b.meta?.volume ?? 0))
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
  const stats = allDone ? `Finished · ${plural(all, g.unit)}${size ? ` · ${bytes(size)}` : ''}`
    : [`${done} of ${plural(all, g.unit)} done`, `${Math.floor(progress * 100)}%`, speed ? `${(speed / 1e6).toFixed(1)} MB/s` : '',
       paused ? `${paused} paused` : '', problems ? `${problems} with a problem` : ''].filter(Boolean).join(' · ')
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
      : `Episode ${j.meta?.episode}${j.meta?.episodeName ? ` · ${j.meta.episodeName}` : ''}`)
    : j.meta?.season ? `${j.meta.name} · ${episodeLabel(j.meta.season, j.meta.episode)}`
    : isManga ? `${j.meta.name} · Chapter ${j.meta.chapter}`
    : isRaw ? `${j.meta.name} · ${j.meta.volume ? `Volume ${j.meta.volume}` : 'Every volume'} (Japanese)`
    : isNovel ? `${j.meta.name} · Volume ${j.meta.volume} (light novel)`
    : j.kind === 'anime' && j.meta?.episode ? `${j.meta.name} · Episode ${j.meta.episode}` : (j.meta?.name || j.title)
  let stats
  if (j.error) stats = `Problem: ${esc(j.error)}`
  else if (isManga) stats = j.done ? `Finished · ${j.pages} pages` : j.pages ? `${j.downloaded} of ${j.pages} pages` : 'Waiting…'
  else if (j.done) stats = `Finished · ${bytes(j.size)}`
  else if (j.paused) stats = `Paused · ${Math.floor(j.progress * 100)}%`
  else if (!j.ready) stats = 'Finding people to download from…'
  else stats = `${Math.floor(j.progress * 100)}% · ${bytes(j.downloaded)} of ${bytes(j.size)} · ${(j.speed / 1e6).toFixed(1)} MB/s · ${j.peers} people${j.timeLeft ? ` · ${clock(j.timeLeft)} left` : ''}`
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

// ----- Moving between pages -----

export const current = { meta: null, progress: null, season: null, ticket: 0, lastArt: null }

// Coming back to a search (Back, or its tab in the side bar) shows the same results at the same spot, at once.
// Kept while Kotatsu is open.
const visits = new Map() // page address -> where it was scrolled to when you left
const lastSearch = {} // tab -> its last search address, or the kind picked there (Shows, TV series...)
let homePick = null // the kind's page you went to with Home's type picker: Home brings you back to it after a title
const searchCache = new Map() // search address -> { html, at }
// Back (or Forward) to any page shows it where you left it, rows scrolled sideways too (user asked, 2026-11-29). Each
// step in the history gets its own mark, so clicking through to a page anew still starts at the top.
const steps = new Map() // history step -> { top, rows }
let stepCount = 0
const whereNow = () => ({ top: page.scrollTop, rows: [...page.querySelectorAll('.slides')].map((r) => r.scrollLeft) })
// The main tabs are also kept as they were drawn, so Back shows the very same page at once and the spot is still there
// (drawing it again filled rows in later, after the spot had been given up on, and you landed at the top). Kept for 10
// minutes, and dropped whenever something plays (Continue watching changes then).
const SNAPSHOT_TABS = new Set(['home', 'movies', 'anime', 'manga', 'planning'])
// Only Back brings these back as they were; opening them from the side bar draws them fresh.
const BACK_ONLY = new Set(['planning'])
const snapshots = new Map() // history step -> { html, at, spot }
// The same tab opened again from the side bar (Home after a movie's page, say) comes back the same way, where you were.
const tabSnapshots = new Map() // tab -> { html, at, spot }
const forgetSnapshots = () => { snapshots.clear(); tabSnapshots.clear() }
window.addEventListener('kotatsu-played', forgetSnapshots)

// Movies and shows still being checked for sources when the page was drawn: posters whose titles turn out to have none
// are taken away a little later (Planning keeps what you put there). A few looks, while the page stays the same.
function dropNoSources(ticket, looks = [4000, 15000, 40000, 90000]) {
  if (!looks.length) return
  setTimeout(async () => {
    if (ticket !== current.ticket) return
    const cards = [...page.querySelectorAll('a.poster[href^="#/title/"]')].filter((a) => !a.closest('.planning'))
    const ids = [...new Set(cards.map((a) => a.getAttribute('href').split('/')[3]).filter(Boolean))]
    if (!ids.length) return
    const none = new Set(await api('/api/no-sources', { ids }).catch(() => []))
    if (ticket !== current.ticket) return
    for (const a of cards) if (none.has(a.getAttribute('href').split('/')[3])) (a.closest('.seenable') || a).remove()
    dropNoSources(ticket, looks.slice(1))
  }, looks[0])
}

async function show() {
  if (current.hash && current.hash !== location.hash) {
    visits.set(current.hash, whereNow())
    // A search you scrolled down: everything loaded so far comes back with it.
    const results = page.querySelector('.search-results')
    if (results && searchCache.has(current.hash)) searchCache.get(current.hash).html = results.outerHTML
  }
  if (current.step) steps.set(current.step, whereNow())
  // Only a page you're leaving is kept: one drawn again where it is (after removing something, say) must really redraw.
  const leaving = current.step && current.step !== history.state?.kotatsuStep
  if (leaving && current.snapshot && current.ticket === current.drawnTicket) {
    const kept = { html: page.innerHTML, at: Date.now(), spot: whereNow(), slides: current.slides, slide: current.slide }
    snapshots.set(current.step, kept)
    tabSnapshots.set(current.snapshot, kept)
  }
  let step = history.state?.kotatsuStep
  const returning = Boolean(step) // a step you've been on before: Back, Forward, or the page drawn again
  if (!step) {
    step = `${Date.now()}-${++stepCount}`
    history.replaceState({ ...(history.state || {}), kotatsuStep: step }, '')
  }
  current.step = step
  const hash = location.hash
  current.hash = hash
  const [pathPart, query = ''] = location.hash.slice(2).split('?')
  const [name, ...rest] = (pathPart || 'home').split('/')
  const params = new URLSearchParams(query)
  for (const link of document.querySelectorAll('.rail a[data-tab]')) {
    const on = link.dataset.tab === name || (name === 'title' && link.dataset.tab === 'movies')
    link.classList.toggle('active', on)
    if (on) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const q = (params.get('q') || '').trim()
  const extra = extraTabs[name]
  const searchable = searchText(name) && !rest[0] ? name : null
  const kindPage = searchable && !q && onlyKind(name, params)
  const searching = searchable && !kindPage && (q || filtersOn(name, params))
  if (searching || kindPage) lastSearch[name] = hash
  else if (searchable) delete lastSearch[name]
  if (homePick && !rest[0]) homePick = kindPage ? hash : null // another tab, or everything: Home is Home again
  current.snapshot = !searching && !rest[0] && SNAPSHOT_TABS.has(name) ? (kindPage ? `${name}?${query}` : name) : null // a kind's page is kept on its own
  const redraw = returning && !leaving // the same page drawn again: never from a kept copy
  const snap = current.snapshot && !redraw && (returning ? snapshots.get(step) : !BACK_ONLY.has(name) && tabSnapshots.get(current.snapshot))
  const kept = snap?.at > Date.now() - 600000 ? snap.html : null
  if (kept) { current.slides = snap.slides; current.slide = snap.slide || 0 } // the banner goes on from the same slide
  const cached = kept ?? (searching && !extra && searchCache.get(hash)?.at > Date.now() - 600000 ? searchCache.get(hash).html : null)
  const draw = kept ? async () => kept : kindPage ? (pageKind(name, params)?.webnovel ? () => webNovelHome(params) : pages[name]) : searching
    ? async () => cached ?? searchPage(name, q, params).then((h) => { if (!extra && !/^(critics|audience)$/.test(params.get('sort') || '')) searchCache.set(hash, { html: h, at: Date.now() }); return h })
    : pages[name] || extra?.page || pages.home
  const keepScroll = (draw === pages.title && current.drawn === pathPart) || Boolean(cached)
  const scroll = page.scrollTop
  // Only the page asked for last is shown, even if an earlier one finishes loading after it.
  const ticket = ++current.ticket
  if (!keepScroll) {
    current.slides = null
    page.innerHTML = skeleton
  }
  let html
  try {
    if (!plannedReady) loadPlanned()
    await plannedReady
    html = await draw(params, rest)
    if (searchable && !kept) html = searchBox(searchable, q, params) + html
  } catch (error) {
    html = `<div class="content"><p class="empty">Couldn't load this page: ${esc(error.message)}</p><div><button class="btn" data-action="retry">Try again</button></div></div>`
  }
  if (ticket !== current.ticket) return
  page.innerHTML = html
  // Every page gets the soft colour glow: from its banner, else its first artwork, else what you watched last.
  const ambient = page.querySelector('#ambient')
  if (ambient?.style.backgroundImage) { if (!extra?.ownArt) current.lastArt = ambient.style.backgroundImage } // an extra tab's art can stay its own
  else {
    const art = [...page.querySelectorAll('.poster .art, .resume .shot, .download .art, .episode .shot')].map((el) => el.style.backgroundImage).find(Boolean) || current.lastArt
    ambient?.remove()
    if (art) page.insertAdjacentHTML('afterbegin', `<div class="ambient" id="ambient" style="background-image:${art.replace(/"/g, "'")}"></div>`)
  }
  current.drawn = pathPart
  current.drawnTicket = ticket
  if (kept && name === 'home' && !isPhone) goal.load() // today's words may have been added since
  dropNoSources(ticket)
  fillStills(page)
  moreResults()
  lazyRows()
  makeCarousels(page)
  anime.markFillerCards()
  const back = (returning && steps.get(step)) || (kept && snap.spot) || (searching && visits.get(hash))
  if (back) {
    const put = () => {
      page.scrollTop = back.top
      page.querySelectorAll('.slides').forEach((r, i) => { r.scrollLeft = back.rows[i] || 0 })
    }
    put()
    // Rows that fill in a moment later (pictures, the add-on tabs): put it back again once they have, unless you've
    // scrolled since.
    let tries = 0
    let left = page.scrollTop
    const again = () => {
      if (ticket !== current.ticket || ++tries > 15 || page.scrollTop !== left || Math.abs(page.scrollTop - back.top) < 2) return
      put()
      left = page.scrollTop
      setTimeout(again, 100)
    }
    setTimeout(again, 100)
  } else page.scrollTop = draw === pages.title && current.drawn === pathPart ? scroll : 0
  if (searchable && q && !back) page.querySelector('.top-search input')?.focus({ preventScroll: true })
  if (page.querySelector('#update-section')) drawUpdates()
  const cacheLabel = page.querySelector('#cache-size')
  if (cacheLabel) api('/api/cache').then((r) => { cacheLabel.textContent = cacheText(r.bytes) }).catch(() => {})
  const discordState = page.querySelector('#discord-state')
  if (discordState) api('/api/discord').then((r) => { discordState.textContent = r.connected ? 'Connected to Discord' : "Discord isn't open, or the Application ID is wrong" }).catch(() => {})
}

// Rows that slide sideways, like Seanime's: one line of cards, with arrows when there are more than fit.
// Every row of cards (Continue watching, Your list, Popular…) slides sideways; only result grids (search, Planning) stay grids.
export function makeCarousels(root) {
  const rows = [...root.querySelectorAll('.resume-row, .section > .posters, .section > .carousel > .posters')].filter((row) => !row.closest('.grid-section'))
  for (const row of rows) {
    if (row.kotatsuCarousel) continue
    row.kotatsuCarousel = true
    // A page put back as it was (Back) already has its rows wrapped, but its arrows have no clicks yet.
    let wrap = row.closest('.carousel')
    if (!wrap) {
      wrap = document.createElement('div')
      wrap.className = 'carousel'
      row.before(wrap)
      wrap.append(row)
      row.classList.add('slides')
      wrap.insertAdjacentHTML('beforeend', `<button class="slide-arrow prev" aria-label="Back" hidden>${icons.back}</button><button class="slide-arrow next" aria-label="More" hidden>${icons.back}</button>`)
    }
    const prev = wrap.querySelector('.prev')
    const next = wrap.querySelector('.next')
    const update = () => {
      prev.hidden = row.scrollLeft < 4
      next.hidden = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4
    }
    const step = (dir) => row.scrollBy({ left: dir * row.clientWidth * 0.9, behavior: 'smooth' })
    prev.addEventListener('click', (e) => { e.stopPropagation(); step(-1) })
    next.addEventListener('click', (e) => { e.stopPropagation(); step(1) })
    row.addEventListener('scroll', update, { passive: true })
    new ResizeObserver(update).observe(row)
    update()
  }
}


// Every sliding row can be dragged sideways with the mouse, and flicked (it carries on a little). A drag never opens
// the card it started on. Set once for the whole page, so rows drawn later (and pages put back by Back) work too.
{
  let drag = null
  let dragged = false
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const row = e.target.closest('.slides')
    if (!row || e.target.closest('button, input, select, textarea') || row.scrollWidth <= row.clientWidth) return
    // Grabbing a row that's still gliding stops it where it is (scrollLeft is where it is on screen right now).
    drag = { row, x: e.clientX, left: row.scrollLeft, moved: false, samples: [[e.clientX, performance.now()]], id: e.pointerId }
    dragged = false
  })
  window.addEventListener('pointermove', (e) => {
    if (!drag) return
    const dx = e.clientX - drag.x
    if (!drag.moved && Math.abs(dx) < 6) return
    if (!drag.moved) {
      drag.moved = true
      drag.row.classList.add('dragging')
      try { drag.row.setPointerCapture(drag.id) } catch { /* the pointer already went */ } // keeps tracking outside the row
    }
    drag.row.scrollLeft = drag.left - dx
    drag.samples.push([e.clientX, performance.now()])
    if (drag.samples.length > 5) drag.samples.shift()
  })
  window.addEventListener('pointerup', () => {
    if (!drag) return
    const { row, moved, samples } = drag
    drag = null
    if (!moved) return
    dragged = true
    // A flick carries on to where it would come to rest (the speed of the last few moves, slowing down like a scroll),
    // then lands on the nearest card instead of half way through one.
    const [x0, t0] = samples[0]
    const [x1, t1] = samples[samples.length - 1]
    const recent = performance.now() - t1 < 80 // held still before letting go: no throw
    const speed = recent && t1 > t0 ? ((x1 - x0) / (t1 - t0)) * 1000 : 0 // pixels per second
    const rate = 0.998
    const resting = row.scrollLeft - (speed / 1000) * rate / (1 - rate)
    const first = row.firstElementChild
    const step = first ? first.getBoundingClientRect().width + parseFloat(getComputedStyle(row).columnGap || '0') : 1
    const target = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, Math.round(resting / step) * step))
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollTo({ left: target, behavior: still ? 'auto' : 'smooth' })
    setTimeout(() => row.classList.remove('dragging'), still ? 0 : 520) // the row's own snapping comes back once it has landed
  })
  document.addEventListener('click', (e) => {
    if (!dragged) return
    dragged = false
    if (e.target.closest('.slides')) { e.preventDefault(); e.stopPropagation() }
  }, true)
  document.addEventListener('dragstart', (e) => { if (e.target.closest?.('.slides')) e.preventDefault() })
}

window.addEventListener('hashchange', show)
if (location.hash.startsWith('#/discover')) location.hash = '#/home'
if (!location.hash) location.hash = '#/home'
show()

// ----- Play and Download -----

// The details the player and the progress list need, for a movie or one episode.
function describe(videoId) {
  const meta = current.meta
  const episode = meta.episodes.find((e) => e.id === videoId)
  return {
    id: meta.id, type: meta.type, name: meta.name, poster: meta.poster, background: meta.background, logo: meta.logo,
    country: meta.country, videoId,
    season: episode?.season ?? null, episode: episode?.episode ?? null, episodeName: episode?.name || '',
  }
}

// The episode after this one, for the player's Next episode.
function nextVideo(videoId) {
  const list = current.meta?.episodes || []
  const at = list.findIndex((e) => e.id === videoId)
  const n = at >= 0 ? list[at + 1] : null
  return n ? { label: episodeLabel(n.season, n.episode), play: () => start(n.id, 'stream') } : null
}

async function start(videoId, mode, chosen) {
  const info = describe(videoId)
  const saved = current.progress
  const onPC = current.meta.onPC?.includes(videoId)
  if (onPC && mode === 'download') return toast('Already on your PC', 'good')
  // On your PC (your folder, or downloaded by Kotatsu): plays from the file. Asked fresh every time, so Next episode
  // (also from the phone remote) finds episodes that finished downloading after this page opened; streams otherwise.
  const opened = chosen || mode === 'download' ? null : await api('/api/local/open', { videoId, meta: info }).catch(() => null)
  if (opened) {
    const { key, url, pcKey } = opened // url: your PC's copy, when the phone plays it over Wi-Fi
    const resumeAt = saved?.videoId === videoId && !saved.finished ? saved.position : 0
    return openPlayer({ key, url, pcKey, info, stream: null, resumeAt, next: nextVideo(videoId), otherSource: () => showSources(videoSources(videoId)), onClose: () => show() })
  }
  // Finding the source and starting it. Play runs this inside the player, so its loading screen shows straight away.
  // skip: sources the player already gave up on (nobody connected), so the next best one is used.
  const prepare = async (skip = []) => {
    let stream = chosen && !skip.length ? { ...chosen, picked: true } : null // picked yourself: Resume keeps it even if it looks bad
    // Resuming uses the same source as last time, so the spot matches: always one you picked yourself, otherwise only
    // while it isn't far bigger than today's best (Captain Phillips came back on a 26 GB REMUX at 0.4 MB/s when a
    // 2-4 GB copy was there, user saw it 2026-12-16).
    const last = !stream && !skip.length && mode === 'stream' && saved?.videoId === videoId ? saved.stream : null
    if (last?.picked) stream = last
    if (!stream) {
      const { streams, best } = await api(`/api/streams?type=${info.type}&id=${encodeURIComponent(videoId)}`)
      const gb = (size) => { const m = /([\d.]+)\s*([KMGT])B/i.exec(size || ''); return m ? Number(m[1]) * { K: 1e-6, M: 1e-3, G: 1, T: 1000 }[m[2].toUpperCase()] : null }
      if (last && (!best || !(gb(last.size) > 2 * gb(best.size)))) stream = last
      else stream = best && !skip.includes(best.infoHash) ? best : streams.find((s) => !skip.includes(s.infoHash) && s.seeders >= 5)
      if (!stream) throw new Error("Couldn't find any sources for this one.")
    }
    const { key } = await api('/api/open', {
      ...stream, title: info.name, kind: info.type, mode, meta: info,
    })
    return { key, stream }
  }
  if (mode === 'download') {
    await prepare()
    toast(`Downloading ${info.episode ? `${info.name} ${episodeLabel(info.season, info.episode)}` : info.name}`, 'good')
    updateBadge()
    return
  }
  const resumeAt = saved?.videoId === videoId && !saved.finished ? saved.position : 0
  openPlayer({ prepare, info, resumeAt, next: nextVideo(videoId), otherSource: () => showSources(videoSources(videoId)), onClose: () => show() })
}

// ----- Sources panel, like Stremio's: every Torrentio source, with the best 1080p pick on top -----

const QUALITY_FILTERS = [['all', 'All'], ['4k', '4K'], ['1080', '1080p'], ['720', '720p'], ['other', 'Other']]
function qualityGroup(s) {
  const q = s.quality.toLowerCase()
  if (/4k|2160/.test(q)) return '4k'
  if (q.includes('1080')) return '1080'
  if (q.includes('720')) return '720'
  return 'other'
}
const qualityName = (s) => ({ '4k': '4K', 1080: '1080p', 720: '720p' }[qualityGroup(s)] || s.quality.split(/[\s|]/)[0] || '?')

function closeSources() {
  closeDrawer()
}

// The panel for a movie or a show's episode.
function videoSources(videoId) {
  const info = describe(videoId)
  const meta = current.meta
  return {
    name: meta.name, poster: meta.poster, background: meta.background,
    sub: info.episode ? `${episodeLabel(info.season, info.episode)} - ${info.episodeName}` : meta.year,
    load: () => api(`/api/streams?type=${meta.type}&id=${encodeURIComponent(videoId)}`),
    start: (stream, mode) => start(videoId, mode, stream),
  }
}

// ctx: { name, sub, poster, background, load() -> { streams, best }, start(stream, mode) }. Shared by movies, shows and anime.
export async function showSources(ctx) {
  closeSources()
  current.sourceCtx = ctx
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Sources">
      <div class="drawer-head" ${bg(ctx.background)}>
        <div class="art" ${bg(ctx.poster)}></div>
        <div><b>${esc(ctx.name)}</b><span>${esc(ctx.sub || '')}</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-filters"></div>
      <div class="drawer-list">${'<div class="skeleton" style="height:78px;border-radius:12px"></div>'.repeat(6)}</div>
    </aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
  const { streams, best } = await ctx.load()
  if (!document.body.contains(root)) return
  Object.assign(current, { streams, best, sourceFilter: 'all' })
  drawSources()
}

function streamRow(s, isBest) {
  const n = current.streams.indexOf(s)
  return `<div class="stream ${isBest ? 'best' : ''}">
    <button class="go" data-action="play-source" data-n="${n}" title="Play this source">
      <div class="q"><b>${esc(qualityName(s))}</b>${isBest ? '<i>BEST</i>' : ''}</div>
      <div class="what">
        <span class="rel">${esc(s.release)}</span>
        <div class="meta"><span class="seeds ${s.seeders < 10 ? 'low' : ''}">${s.seeders} seeders</span>${s.size ? `<span>${esc(s.size)}</span>` : ''}${s.source ? `<span>${esc(s.source)}</span>` : ''}${s.flags ? `<span>${esc(s.flags)}</span>` : ''}</div>
        ${s.tags.length ? `<div class="tags">${s.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    </button>
    ${current.sourceCtx?.noDownload ? '' : `<button class="dl" data-action="download-source" data-n="${n}" aria-label="Download this source" title="Download this source">${icons.download}</button>`}
  </div>`
}

function drawSources() {
  const root = document.getElementById('drawer-root')
  if (!root) return
  const { streams, best, sourceFilter } = current
  const count = (key) => (key === 'all' ? streams.length : streams.filter((s) => qualityGroup(s) === key).length)
  root.querySelector('.drawer-filters').innerHTML = QUALITY_FILTERS.filter(([key]) => key === 'all' || count(key))
    .map(([key, label]) => `<button class="${key === sourceFilter ? 'on' : ''}" data-action="source-filter" data-filter="${key}">${label}<small>${count(key)}</small></button>`).join('')
  const shown = streams.filter((s) => sourceFilter === 'all' || qualityGroup(s) === sourceFilter)
  let html = ''
  if (!streams.length) html = '<p class="empty">No sources found for this one.</p>'
  else {
    if (best && sourceFilter === 'all') html += `<div class="label">Best pick</div>${streamRow(best, true)}<div class="label">All sources</div>`
    html += shown.map((s) => streamRow(s, false)).join('')
  }
  root.querySelector('.drawer-list').innerHTML = html
}

// ----- Clicks -----

document.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]')
  if (!el) return
  event.preventDefault()
  const a = el.dataset
  try {
    if (a.action === 'play') await start(a.video, 'stream')
    else if (a.action === 'download') await start(a.video, 'download')
    else if (a.action === 'sources') await showSources(videoSources(a.video))
    else if (a.action === 'anime-watching') {
      el.disabled = true
      const rewatch = a.status === 'REPEATING'
      await api(`/api/anime/${a.id}/list`, rewatch ? { status: 'REPEATING', progress: 0 } : { status: 'CURRENT' }).finally(() => { el.disabled = false })
      toast(`AniList updated: ${rewatch ? 'Rewatching' : 'Watching'}`, 'good')
      show()
    } else if (a.action === 'filters-clear') {
      const tab = el.closest('.filter-bar').dataset.tab
      location.hash = searchHash(tab, typedWords(tab), {})
    } else if (extraAction(a.action)) await extraAction(a.action)(a)
    else if (a.action === 'play-source' || a.action === 'download-source') {
      const ctx = current.sourceCtx
      closeSources()
      await ctx.start(current.streams[a.n], a.action === 'play-source' ? 'stream' : 'download')
      if (a.action === 'download-source') updateBadge()
    } else if (a.action === 'close-sources') closeSources()
    // Anime
    else if (a.action === 'anime-next') await anime.playAnime(a.id, await anime.homeEpisode(a.id, a.episode))
    else if (a.action === 'anime-play') await anime.playAnime(current.anime.id, a.episode)
    else if (a.action === 'anime-download') {
      await anime.playAnime(current.anime.id, a.episode, 'download')
      updateBadge()
      // In the Download panel, the episode's button turns into a tick.
      if (el.closest('#drawer-root')) el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    } else if (a.action === 'anime-sources') anime.animeSources(current.anime.id, a.episode)
    else if (a.action === 'anime-download-panel') await anime.downloadPanel()
    // Manga
    else if (a.action === 'manga-read') {
      closeDrawer()
      await manga.openReader(a.id, a.chapter, a.page, a.lang === 'ja' ? 'ja' : 'en')
    } else if (a.action === 'raw-read') await manga.openReader(current.manga.id, a.volume, 1, true)
    // Light novels
    else if (a.action === 'novel-read') await novel.openNovel(current.manga.id, a.volume, a.chapter, a.pct)
    else if (a.action === 'webnovel-read') await novel.openWebNovel(a.slug, a.n, a.pct)
    else if (a.action === 'novel-get') novel.novelPanel()
    else if (a.action === 'novel-download' || a.action === 'novel-download-all') {
      await novel.downloadNovel(a.action === 'novel-download-all' ? 'all' : a.volume)
      updateBadge()
      if (a.action === 'novel-download') el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    }
    else if (a.action === 'raw-download') {
      await manga.downloadRaw(a.volume)
      updateBadge()
      el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    } else if (a.action === 'raw-download-all' || a.action === 'raw-download-bundle') {
      await manga.downloadRaw(a.action === 'raw-download-all' ? 'all' : 'bundle')
      updateBadge()
    } else if (a.action === 'raw-next') await manga.addNextVolume()
    else if (a.action === 'words-kind') manga.pickKind(a.kind)
    else if (a.action === 'chapter-range') manga.showRange(a.range)
    else if (a.action === 'episode-range') anime.showEpisodeRange(a.range)
    else if (a.action === 'manga-download-panel') manga.downloadPanel()
    else if (a.action === 'manga-download') {
      await manga.downloadChapters([Number(a.chapter)])
      updateBadge()
      el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    } else if (a.action === 'manga-download-all' || a.action === 'manga-download-unread') {
      closeDrawer()
      await manga.downloadChapters(manga.missingChapters(a.action === 'manga-download-unread'))
      updateBadge()
    }
    else if (a.action === 'download-tab') anime.downloadTab(a.tab)
    else if (a.action === 'anime-audio') {
      try { localStorage.setItem(`audio:${current.anime.id}`, a.audio) } catch { /* private window */ }
      el.parentElement.querySelectorAll('button').forEach((b) => { const on = b === el; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) })
      page.classList.toggle('english-audio', a.audio === 'en') // the Japanese subtitles chip only shows with Japanese audio
      anime.showWords()
    }
    else if (a.action === 'anime-filler') {
      try { localStorage.setItem(`filler:${current.anime.id}`, a.filler) } catch { /* private window */ }
      el.parentElement.querySelectorAll('button').forEach((b) => { const on = b === el; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) })
    }
    else if (a.action === 'episode-pick') anime.pickEpisode(a.episode)
    else if (a.action === 'episode-source') {
      await anime.downloadSource(Number(a.n), el.closest('.drawer-list'))
      updateBadge()
    }
    else if (a.action === 'season-pack') {
      await anime.downloadSeason(Number(a.n))
      updateBadge()
    }
    else if (a.action === 'external') window.kotatsu.openExternal(a.url)
    // AniList and Seanime
    else if (a.action === 'anilist-seanime') {
      const r = await api('/api/seanime/import', { useLogin: true })
      toast(r.account.loggedIn ? `Logged in as ${r.account.name}` : "Seanime's login didn't work; log in with AniList instead.", r.account.loggedIn ? 'good' : 'bad')
      show()
    } else if (a.action === 'seanime-import') {
      const r = await api('/api/seanime/import', { useLogin: false })
      toast(`${r.total} episodes on your PC${r.added ? ` (${r.added} new)` : ''}`, 'good')
      show()
    } else if (a.action === 'anilist-login') {
      const box = document.getElementById('anilist-client')
      const id = box.querySelector('[name=client-id]').value.trim()
      if (id) await anilistLogin(id)
      else box.hidden = false
    } else if (a.action === 'anilist-login-id') {
      const id = document.querySelector('[name=client-id]').value.trim()
      if (!/^\d+$/.test(id)) return toast('The Client ID is a number, like 12345.', 'bad')
      await api('/api/anilist/client-id', { clientId: id })
      await anilistLogin(id)
    } else if (a.action === 'anilist-logout') {
      await api('/api/anilist/logout', {})
      show()
    } else if (a.action === 'omdb-save') {
      const key = document.querySelector('[name=omdb-key]').value.trim()
      if (!key) return
      await api('/api/settings', { omdbKey: key })
      toast('OMDb key saved', 'good')
      show()
    }
    else if (a.action === 'source-filter') {
      current.sourceFilter = a.filter
      drawSources()
    } else if (a.action === 'back') history.back()
    else if (a.action === 'season') location.hash = `#/title/${current.meta.type}/${current.meta.id}?season=${a.season}`
    else if (a.action === 'resume') {
      const p = (await api('/api/progress')).find((x) => x.id === a.id)
      if (p.finished && p.next) {
        // Finished: play the next episode from the start.
        if (p.type === 'anime') return await anime.playAnime(p.anilistId, await anime.homeEpisode(p.anilistId, p.next.episode))
        if (p.type === 'manga') return await manga.openReader(p.anilistId, p.next.episode, 1, String(p.id).startsWith('mgjc') ? 'ja' : 'en')
        if (p.type === 'manga-webnovel') return await novel.openWebNovel(String(p.id).slice(3), p.next.episode, 0)
        if (p.type === 'manga-novel') return await novel.openNovel(p.anilistId, p.next.episode, Number(/:(\d+)$/.exec(p.next.videoId)?.[1]) || 0, 0)
        current.meta = await api(`/api/meta?type=${p.type}&id=${p.id}`)
        current.progress = p
        return await start(p.next.videoId, 'stream')
      }
      if (p.type === 'anime') return await anime.resumeAnime(p)
      if (p.type === 'manga') return await manga.openReader(p.anilistId, p.episode, p.position, String(p.id).startsWith('mgjc') ? 'ja' : 'en')
      if (p.type === 'manga-raw') return await manga.openReader(p.anilistId, p.episode, p.position, true)
      if (p.type === 'manga-webnovel') return await novel.openWebNovel(String(p.id).slice(3), p.episode, p.position)
      if (p.type === 'manga-novel') return await novel.openNovel(p.anilistId, p.episode, Number(/:(\d+)$/.exec(p.videoId)?.[1]) || 0, p.position)
      current.meta = await api(`/api/meta?type=${p.type}&id=${p.id}`)
      current.progress = p
      await start(p.videoId, 'stream')
    } else if (a.action === 'download-group') {
      if (openGroups.has(a.group)) openGroups.delete(a.group)
      else openGroups.add(a.group)
      refreshDownloads()
    } else if (a.action === 'group-job') {
      await Promise.all(a.keys.split(',').map((key) => api(`/api/jobs/${key}/${a.do}`, {}).catch(() => {})))
      refreshDownloads()
    } else if (a.action === 'group-remove') {
      const done = a.done === 'true'
      const n = a.keys.split(',').length
      if (!confirm(done ? `Delete these ${n} downloads from your PC?` : `Cancel these ${n} downloads and delete what was downloaded?`)) return
      for (const key of a.keys.split(',')) await api(`/api/jobs/${key}/remove`, { deleteFile: true }).catch(() => {})
      refreshDownloads()
      updateBadge()
    } else if (a.action === 'job') {
      await api(`/api/jobs/${a.key}/${a.do}`, {})
      refreshDownloads()
    } else if (a.action === 'remove') {
      const done = a.done === 'true'
      if (!confirm(done ? 'Delete this download from your PC?' : 'Cancel this download and delete what was downloaded?')) return
      await api(`/api/jobs/${a.key}/remove`, { deleteFile: true })
      refreshDownloads()
    } else if (a.action === 'show-file') window.kotatsu.showInFolder(a.path)
    else if (a.action === 'anime-reveal') {
      // "On your PC" under an episode: File Explorer opens with that episode's file picked out.
      const found = await api(`/api/anime/${current.anime.id}/file/${Number(a.episode)}`).catch(() => null)
      if (found?.path) window.kotatsu.showInFolder(found.path)
      else toast("That episode isn't on your PC any more.", 'bad')
    }
    else if (a.action === 'play-download') {
      const j = (await api('/api/jobs')).find((x) => x.key === a.key)
      if (j.meta?.japanese) return location.hash = `#/manga/${j.meta.anilistId}?lang=ja`
      if (j.meta?.type === 'manga-novel') return location.hash = `#/manga/${j.meta.anilistId}`
      if (j.kind === 'manga') return await manga.openReader(j.meta.anilistId, j.meta.chapter, 1, j.meta.japanese ? 'ja' : 'en')
      openPlayer({ key: j.key, info: j.meta, stream: null, resumeAt: 0, onClose: () => show() })
    } else if (a.action === 'folder') {
      const s = await api('/api/settings')
      const chosen = await window.kotatsu.pickFolder(s.folders[a.kind])
      if (chosen) {
        await api('/api/settings', { folders: { [a.kind]: chosen } })
        show()
      }
    } else if (a.action === 'download-season') {
      el.disabled = true
      const r = await api('/api/series/download-season', { id: current.meta.id, season: Number(a.season) }, { wait: 300000 }).finally(() => { el.disabled = false })
      const missing = r.missing || []
      if (r.queued) toast(`Downloading ${r.queued} episode${r.queued === 1 ? '' : 's'} of season ${a.season}${missing.length ? `. No source found for: ${missing.join(', ')}` : ''}`, 'good')
      else toast(missing.length ? 'No sources found for the episodes you\'re missing.' : 'Every episode of this season is already on your PC or downloading', missing.length ? 'bad' : '')
      updateBadge()
    } else if (a.action === 'discord-rail') {
      const s = await api('/api/settings')
      // Not set up yet: the one-time Application ID in Settings first.
      if (!s.discord.appId) {
        location.hash = '#/settings'
        setTimeout(() => document.getElementById('discord-app')?.scrollIntoView({ block: 'center' }), 600)
        return toast('Discord needs an Application ID once. Paste it in Settings, then the button switches it on or off.')
      }
      const r = await api('/api/settings', { discord: { on: !s.discord.on } })
      drawDiscordToggle(r.discord.on)
      toast(r.discord.on ? 'Discord status on' : 'Discord status off', 'good')
      if (location.hash.startsWith('#/settings')) show()
    } else if (a.action === 'discord-save') {
      const id = document.querySelector('[name="discord-app"]').value.trim()
      if (!/^\d{15,25}$/.test(id)) return toast('That doesn\'t look like an Application ID (a long number).', 'bad')
      await api('/api/settings', { discord: { on: true, appId: id } })
      show()
    } else if (a.action === 'more') {
      const d = el.previousElementSibling
      const open = d.classList.toggle('open')
      el.textContent = open ? 'Less' : 'More'
    } else if (a.action === 'letterboxd-save') {
      const value = document.querySelector('[name="letterboxd"]').value.trim()
      if (!value) return toast('Type your Letterboxd name first.', 'bad')
      el.disabled = true
      await api('/api/settings', { letterboxd: value }, { wait: 120000 }).finally(() => { el.disabled = false })
      show()
    } else if (a.action === 'trakt-app') {
      const clientId = document.querySelector('[name="trakt-id"]').value.trim()
      const clientSecret = document.querySelector('[name="trakt-secret"]').value.trim()
      if (!clientId || !clientSecret) return toast('Paste both the Client ID and the Client Secret.', 'bad')
      el.disabled = true
      await api('/api/settings', { traktApp: { clientId, clientSecret } }, { wait: 30000 }).finally(() => { el.disabled = false })
      show()
      waitForTrakt()
    } else if (a.action === 'trakt-login') {
      await api('/api/trakt/login', {}, { wait: 30000 })
      show()
      waitForTrakt()
    } else if (a.action === 'trakt-sync') {
      el.disabled = true
      const st = await api('/api/trakt/sync', {}, { wait: 60000 }).finally(() => { el.disabled = false })
      toast(st.problem ? st.problem : 'Sent to Trakt', st.problem ? 'bad' : 'good')
      show()
    } else if (a.action === 'trakt-signout') {
      await api('/api/trakt/signout', {})
      show()
    } else if (a.action === 'tmdb-save') {
      const value = document.querySelector('[name="tmdb-key"]').value.trim()
      if (!value) return toast('Paste your TMDB key first.', 'bad')
      await api('/api/settings', { tmdbKey: value }, { wait: 30000 })
      toast('TMDB key saved', 'good')
      show()
    } else if (a.action === 'letterboxd-file') {
      el.nextElementSibling.click()
    } else if (a.action === 'subdl-save') {
      const value = document.querySelector('[name="subdl-key"]').value.trim()
      if (!value) return toast('Paste your SubDL key first.', 'bad')
      await api('/api/settings', { subdlKey: value })
      toast('SubDL key saved', 'good')
      show()
    } else if (a.action === 'jimaku-save') {
      const value = document.querySelector('[name="jimaku-key"]').value.trim()
      if (!value) return toast('Paste your Jimaku key first.', 'bad')
      await api('/api/settings', { jimakuKey: value })
      toast('Jimaku key saved', 'good')
      show()
    } else if (a.action === 'clear-cache') {
      el.disabled = true
      const r = await api('/api/cache/clear', {}).finally(() => { el.disabled = false })
      toast(r.freed ? `Cleared ${bytes(r.freed)}` : 'Nothing to clear', 'good')
      const label = document.getElementById('cache-size')
      if (label) label.textContent = cacheText(r.bytes)
    } else if (a.action === 'after-finish') {
      await api('/api/settings', { afterFinish: a.v })
      el.parentElement.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b === el); b.setAttribute('aria-checked', String(b === el)) })
    } else if (a.action === 'quality') {
      await api('/api/settings', { quality: a.q })
      el.parentElement.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b === el); b.setAttribute('aria-checked', String(b === el)) })
    } else if (a.action === 'pc-scan') {
      window.kotatsuScan = async (code) => {
        window.kotatsuScan = null
        if (!code) return
        try {
          document.getElementById('pc-section').innerHTML = pcSection(await api('/api/pc/link', { code }, { wait: 60000 }))
          toast('Linked with Kotatsu on your PC', 'good')
        } catch (error) { toast(error.message, 'bad') }
      }
      window.KotatsuPhone.scan()
    } else if (a.action === 'pc-link') {
      const box = el.closest('.setting')
      try {
        const p = await api('/api/pc/link', { address: box.querySelector('[name=pc-address]').value, digits: box.querySelector('[name=pc-digits]').value }, { wait: 60000 })
        document.getElementById('pc-section').innerHTML = pcSection(p)
        toast('Linked with Kotatsu on your PC', 'good')
      } catch (error) { toast(error.message, 'bad') }
    } else if (a.action === 'pc-sync') {
      el.disabled = true
      const p = await api('/api/pc/sync', {}, { wait: 90000 }).catch(() => null)
      if (p) document.getElementById('pc-section').innerHTML = pcSection(p)
      toast(p && Date.now() - p.lastSync < 10000 ? 'Swapped with your PC' : "Couldn't reach Kotatsu on your PC. Is it open, and is this phone on the same Wi-Fi?", p && Date.now() - p.lastSync < 10000 ? 'good' : 'bad')
    } else if (a.action === 'pc-unlink') {
      document.getElementById('pc-section').innerHTML = pcSection(await api('/api/pc/unlink', {}))
    } else if (a.action === 'pc-restart') {
      window.KotatsuPhone?.restart?.()
    } else if (a.action === 'pc-app-update') {
      toast('Getting the new app from your PC…')
      window.KotatsuPhone?.installUpdate(a.pc)
    } else if (a.action === 'cloud-save') {
      const box = el.closest('.setting')
      try {
        const c = await api('/api/cloud', { url: box.querySelector('[name=cloud-url]').value, anon: box.querySelector('[name=cloud-key]').value }, { wait: 30000 })
        document.getElementById('cloud-section').innerHTML = cloudSection(c)
      } catch (error) { toast(error.message, 'bad') }
    } else if (a.action === 'running') {
      const s = await api('/api/settings', { [a.key]: el.getAttribute('aria-checked') !== 'true' })
      document.getElementById('running-section').innerHTML = runningSection(s)
    } else if (a.action === 'main-screen') {
      const s = await api('/api/settings', { switchMainScreen: el.getAttribute('aria-checked') !== 'true' })
      document.getElementById('screen-section').innerHTML = screenSection(s)
    } else if (a.action === 'phone-on' || a.action === 'phone-unlink') {
      const p = await api('/api/phone', a.action === 'phone-unlink' ? { unlink: true } : { on: el.getAttribute('aria-checked') !== 'true' })
      document.getElementById('phone-section').innerHTML = phoneSection(p)
      if (a.action === 'phone-unlink') toast('Every phone is unlinked. Scan the new code to link one again.', 'good')
    } else if (a.action === 'log-copy' || a.action === 'log-show') {
      const l = await api('/api/log')
      if (a.action === 'log-show') return l.file ? window.kotatsu.showInFolder(l.file) : toast('Nothing has been logged yet.')
      const text = `Kotatsu ${l.version}\n${l.text || '(nothing logged yet)'}`
      try { await navigator.clipboard.writeText(text); toast('Log copied. Paste it in a message to whoever gave you Kotatsu.', 'good') } catch { toast("Couldn't copy the log.", 'bad') }
    } else if (a.action === 'update-auto') {
      await api('/api/update', { automatic: el.getAttribute('aria-checked') !== 'true' })
      drawUpdates()
    } else if (a.action === 'update-check' || a.action === 'update-download' || a.action === 'update-install') {
      await api('/api/update', { [a.action.slice(7)]: true })
      setTimeout(() => drawUpdates(), 600)
    } else if (a.action === 'english-titles') {
      const on = el.getAttribute('aria-checked') !== 'true'
      await api('/api/settings', { englishTitles: on })
      el.setAttribute('aria-checked', String(on))
      forgetSnapshots()
      searchCache.clear()
      current.manga = null
      toast(on ? 'Titles are in English now' : 'Titles are in their own language again', 'good')
    } else if (a.action === 'goal') {
      await goal.press(el)
    } else if (a.action === 'japanese-words') {
      const on = el.getAttribute('aria-checked') !== 'true'
      await api('/api/settings', { japaneseWords: on })
      el.setAttribute('aria-checked', String(on))
      window.dispatchEvent(new Event('kotatsu-words')) // a video playing on in the mini player (player.js)
    } else if (a.action === 'seeding') {
      const on = el.getAttribute('aria-checked') !== 'true'
      await api('/api/settings', { keepSeeding: on })
      el.setAttribute('aria-checked', String(on))
    } else if (a.action === 'retry') show()
    else if (a.action === 'slide') showSlide(Number(a.n))
    else if (a.action === 'hide-next') {
      await api('/api/anime/hide-next', { id: a.id, episode: a.episode })
      toast(`Hid ${a.name} until episode ${Number(a.episode) + 1}`, 'good')
      show()
    } else if (a.action === 'seen') {
      const on = a.seen !== 'true'
      await api('/api/seen', { id: a.id, seen: on })
      forgetSnapshots()
      showSeen(a.id, on)
    } else if (a.action === 'plan') {
      const on = el.getAttribute('aria-pressed') !== 'true'
      const item = JSON.parse(a.item)
      await api('/api/planning', { item, on })
      forgetSnapshots()
      if (on) planned.add(item.id)
      else planned.delete(item.id)
      searchCache.clear()
      showPlanned(item.id, on)
      toast(on ? `Added ${item.name} to Planning` : `Removed ${item.name} from Planning`, 'good')
    } else if (a.action === 'anilist-plan') {
      // Anime and manga: Planning is your AniList Planning list.
      const on = el.getAttribute('aria-pressed') !== 'true'
      el.disabled = true
      try {
        if (on) await api(`/api/anime/${a.id}/list`, { status: 'PLANNING', progress: 0 })
        else await api(`/api/anime/${a.id}/list/remove`, {})
      } catch (error) {
        el.disabled = false
        return toast(`Couldn't change Planning: ${error.message}`, 'bad')
      }
      el.disabled = false
      el.setAttribute('aria-pressed', String(on))
      el.querySelector('span').textContent = on ? 'In Planning' : 'Add to Planning'
      for (const m of [current.manga, current.anime]) if (m && String(m.id) === String(a.id)) m.list = on ? { status: 'PLANNING', progress: 0 } : null
      forgetSnapshots()
      searchCache.clear()
      toast(on ? `Added ${a.name} to Planning (and your AniList)` : `Removed ${a.name} from Planning and your AniList`, 'good')
    } else if (a.action === 'history-more') {
      moreHistory()
    } else if (a.action === 'history-remove') {
      el.disabled = true
      try { await api('/api/history/remove', { key: a.key }) } catch (error) { el.disabled = false; return toast(error.message, 'bad') }
      const line = el.closest('.history-line')
      line.style.transition = 'opacity .2s, transform .2s'
      line.style.opacity = '0'
      line.style.transform = 'translateX(12px)'
      setTimeout(() => {
        const day = line.closest('.history-day')
        line.remove()
        if (day && !day.querySelector('.history-line')) day.remove()
      }, 200)
    } else if (a.action === 'history-clear') {
      if (!confirm('Clear your whole History? Continue watching and your lists stay as they are.')) return
      await api('/api/history/clear', {})
      show()
      toast('History cleared', 'good')
    } else if (a.action === 'unplan') {
      el.disabled = true
      try {
        if (a.kind === 'screen') { await api('/api/planning', { item: JSON.parse(a.item), on: false }); planned.delete(a.id) }
        else await api(`/api/anime/${a.id}/list/remove`, {})
      } catch (error) {
        el.disabled = false
        return toast(`Couldn't remove ${a.name}: ${error.message}`, 'bad')
      }
      forgetSnapshots()
      searchCache.clear()
      // The card goes at once; the counts catch up the next time Planning is drawn.
      const card = el.closest('.removable')
      card.style.transition = 'opacity .2s, transform .2s'
      card.style.opacity = '0'
      card.style.transform = 'scale(.96)'
      setTimeout(() => {
        const section = card.closest('.section')
        card.remove()
        // The row's count goes down; a row left empty goes too.
        const left = section?.querySelectorAll('[data-action="unplan"]').length ?? 1
        if (section && !left) section.remove()
        else if (section?.querySelector('.count')) section.querySelector('.count').textContent = String(left)
      }, 200)
      toast(a.kind === 'screen' ? `Removed ${a.name} from Planning` : `Removed ${a.name} from Planning and your AniList`, 'good')
    } else if (a.action === 'delete-files') {
      const phone = document.documentElement.classList.contains('phone')
      if (!confirm(`Delete ${a.name}${phone ? '' : ' from your PC'}?${a.type === 'movie' ? '' : ' Every downloaded episode goes.'}${phone ? '' : ' You can get it back from the Recycle Bin.'}`)) return
      el.disabled = true
      try {
        await api('/api/on-pc/delete', { type: a.type, id: a.id })
        toast(`Deleted ${a.name}`, 'good')
      } finally {
        el.disabled = false
        forgetSnapshots()
        updateBadge()
        show()
      }
    } else if (a.action === 'forget') {
      await api('/api/progress/remove', { id: a.id })
      forgetSnapshots()
      toast(`Removed ${a.name} from Continue watching`, 'good')
      show()
    }
  } catch (error) {
    toast(error.message, 'bad')
  }
})

// In Planning or not, everywhere that title is on the page.
function showPlanned(id, on) {
  for (const b of document.querySelectorAll(`[data-action="plan"][data-id="${CSS.escape(id)}"]`)) {
    b.setAttribute('aria-pressed', String(on))
    b.title = planLabel(on)
    b.closest('.seenable')?.classList.toggle('is-planned', on)
    if (b.classList.contains('plan-toggle')) b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/^[^:]+/, planLabel(on)))
    else b.querySelector('span').textContent = on ? 'In Planning' : 'Add to Planning'
  }
}

// Seen or not, everywhere that movie is on the page (it moves to the end of its row next time the page opens).
function showSeen(id, on) {
  for (const b of document.querySelectorAll(`[data-action="seen"][data-id="${CSS.escape(id)}"]`)) {
    b.dataset.seen = String(on)
    b.setAttribute('aria-pressed', String(on))
    b.closest('.seenable')?.classList.toggle('is-seen', on)
    if (on) { planned.delete(id); showPlanned(id, false) }
    if (b.classList.contains('seen-toggle')) {
      b.title = seenLabel(on)
      b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/^[^:]+/, seenLabel(on)))
    } else b.querySelector('span').textContent = on ? 'Seen' : 'Mark as seen'
    // Hide seen is on: it goes from the grid.
    if (on && b.closest('[data-hide-seen]')) b.closest('.seenable')?.remove()
  }
}
// The Letterboxd export, from Settings.
document.addEventListener('change', async (event) => {
  const input = event.target.closest('[name="letterboxd-file"]')
  if (!input?.files?.[0]) return
  try {
    const bytes = new Uint8Array(await input.files[0].arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const r = await api('/api/seen/import', { data: btoa(text) }, { wait: 60000 })
    toast(`${r.films} films from Letterboxd`, 'good')
    show()
  } catch (error) { toast(error.message, 'bad') }
})

// On the phone there's no hover: a long press on a movie's poster marks it.
document.addEventListener('contextmenu', (event) => {
  const card = event.target.closest('.seenable')
  if (!card || !document.documentElement.classList.contains('phone')) return
  event.preventDefault()
  card.querySelector('.seen-toggle').click()
})

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form="search"]')
  if (!form) return
  event.preventDefault()
  location.hash = searchHash(form.dataset.tab, form.q.value.trim(), filterValues(form.dataset.tab))
})
// A pointer resting on a poster or a pill (or a finger touching it): the page it opens starts loading now.
function warmLink(a) {
  const href = a.getAttribute('href') || ''
  let m
  if ((m = href.match(/^#\/manga\/(\d+)$/))) return warmUp(`/api/manga/${m[1]}?lang=${localStorage.getItem(`mangaLang:${m[1]}`) === 'ja' ? 'ja' : 'en'}`)
  if ((m = href.match(/^#\/manga\/wn-([a-z0-9-]+)$/))) return warmUp(`/api/webnovels/book?id=${encodeURIComponent(m[1])}`)
  if ((m = href.match(/^#\/anime\/(\d+)$/))) return warmUp(`/api/anime/${m[1]}`)
  if ((m = href.match(/^#\/title\/(movie|series)\/([\w-]+)$/))) return warmUp(`/api/meta?type=${m[1]}&id=${m[2]}`)
  if ((m = href.match(/^#\/(manga|anime|movies)\?(.+)$/))) {
    const params = new URLSearchParams(m[2])
    const kind = onlyKind(m[1], params) && pageKind(m[1], params)
    if (kind) for (const [, url] of kindRowList(m[1], kind).rows.slice(0, 3)) warmUp(url)
  }
}
let warmTimer = null
document.addEventListener('pointerover', (event) => {
  const a = event.target.closest?.('a[href^="#/"]')
  clearTimeout(warmTimer)
  if (a) warmTimer = setTimeout(() => warmLink(a), 80) // resting on it, not just passing over
})
document.addEventListener('touchstart', (event) => { const a = event.target.closest?.('a[href^="#/"]'); if (a) warmLink(a) }, { passive: true })

// Picking a filter lists what fits straight away (with the words typed, if any).
document.addEventListener('change', (event) => {
  const pick = event.target.closest('[data-type-pick]')
  if (pick) {
    const from = pick.closest('form').dataset.tab
    const words = typedWords(from)
    if (from === 'home') homePick = words ? null : pick.value
    location.hash = words ? `${pick.value}${pick.value.includes('?') ? '&' : '?'}q=${encodeURIComponent(words)}` : pick.value
    return
  }
  const select = event.target.closest('.filter-bar select')
  if (!select) return
  const tab = select.closest('.filter-bar').dataset.tab
  location.hash = searchHash(tab, typedWords(tab), filterValues(tab))
})

// ----- Downloads badge and live progress -----

// The Discord button in the side bar: lit when your status is shown.
function drawDiscordToggle(on) {
  const b = document.getElementById('discord-toggle')
  if (!b) return
  b.classList.toggle('on', Boolean(on))
  b.setAttribute('aria-pressed', String(Boolean(on)))
  b.title = `Discord status: ${on ? 'on' : 'off'}`
}
api('/api/settings').then((s) => drawDiscordToggle(s.discord?.on && s.discord?.appId)).catch(() => {})

async function updateNews() {
  const dot = document.getElementById('anime-dot')
  if (!dot) return
  const n = await api('/api/news').catch(() => null)
  dot.hidden = !n?.unseen || location.hash.startsWith('#/anime')
}
updateNews()
setInterval(updateNews, 60 * 1000)

async function updateBadge() {
  try {
    const jobs = await api('/api/jobs')
    const active = jobs.filter((j) => j.mode === 'download' && !j.done && !j.paused).length
    const badge = document.getElementById('download-count')
    badge.hidden = active === 0
    badge.textContent = active
    return jobs
  } catch {
    return null
  }
}

async function refreshDownloads() {
  const list = document.getElementById('download-list')
  if (!list) return
  const jobs = (await api('/api/jobs')).filter((j) => j.mode === 'download')
  list.innerHTML = downloadList(jobs)
}

setInterval(() => {
  updateBadge()
  refreshDownloads().catch(() => {})
}, 2000)
updateBadge()

// ----- Going back: the Back button on title pages, the mouse's back button, Alt+Left. Escape closes the sources panel. -----
const playerOpen = () => Boolean(document.getElementById('player-root').innerHTML)
// With the player or reader open, going back closes it (its own Back button), so you're never stuck in it.
const goBack = () => {
  if (document.getElementById('drawer-root')) return closeSources()
  if (playerOpen()) return document.querySelector('#player-root [data-r="close"], #player-root [data-p="close"], #player-root .loading-back')?.click()
  history.back()
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.getElementById('drawer-root')) {
    event.preventDefault()
    closeSources()
  } else if (event.altKey && event.key === 'ArrowLeft') {
    event.preventDefault()
    goBack()
  }
})
document.addEventListener('mouseup', (event) => {
  if (event.button === 3) {
    event.preventDefault()
    goBack()
  }
})
window.addEventListener('hashchange', closeSources)
// A tab in the side bar goes back to that tab's search or picked kind if you left one open; clicking it again clears it.
document.querySelector('.rail').addEventListener('click', (event) => {
  const link = event.target.closest('a[data-tab], a.logo')
  const tab = link?.dataset.tab || 'home'
  const saved = link && ((tab === 'home' && homePick) || lastSearch[tab])
  if (saved && location.hash !== saved) {
    event.preventDefault()
    location.hash = saved
  }
})

async function anilistLogin(clientId) {
  const token = await window.kotatsu.anilistLogin(clientId)
  if (!token) return toast("Didn't log in.", 'bad')
  const account = await api('/api/anilist/token', { token })
  toast(`Logged in as ${account.name}`, 'good')
  show()
}

// Changing your AniList status on an anime page.
document.addEventListener('change', async (event) => {
  const el = event.target.closest('[data-change]')
  if (!el) return
  try {
    if (el.dataset.change === 'anime-status') await anime.setStatus(el.value)
    if (el.dataset.change === 'manga-status') await manga.setStatus(el.value)
    if (el.dataset.change === 'manga-source') manga.setSource(el.value)
    if (el.dataset.change === 'words-part') manga.pickWords(el.value)
    if (el.dataset.change === 'words-episode') anime.pickWords(el.value)
    if (el.dataset.change === 'raw-pack') manga.showPack(Number(el.value))
    if (el.dataset.change === 'novel-pack') novel.showNovelPack(Number(el.value))
  } catch (error) {
    toast(error.message, 'bad')
  }
})

// A local add-on, if there is one (see addTab). Kotatsu works the same without it.
import('./private.js').catch(() => {})
import('./remote.js').catch(() => {}) // the PC window, steered from the phone app
