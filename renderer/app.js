// Kotatsu's pages. Each page is drawn from data the local server gives, then clicks are handled in one place.
import { openPlayer } from './player.js'
import * as anime from './anime.js'
import * as manga from './manga.js'
import { icons } from './icons.js'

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

export async function api(path, body, { wait } = {}) {
  // Never wait forever: a page that hears nothing for a while shows Try again instead of loading for ever.
  const signal = AbortSignal.timeout(wait || (body === undefined ? 30000 : 90000))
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
const RAIL_NAMES = { home: 'Home', movies: 'Film &amp; TV', anime: 'Anime', manga: 'Manga', downloads: 'Downloads', settings: 'Settings' }
for (const link of document.querySelectorAll('.rail a[data-tab]')) link.insertAdjacentHTML('afterbegin', `${icons[link.dataset.tab]}<span class="rail-name">${RAIL_NAMES[link.dataset.tab]}</span>`)

// ----- Pieces used on several pages -----

// The page of what a Continue card is for (the anime, show, movie or manga), from the button beside its ×.
const pageOf = (p) => (p.type === 'anime' ? `#/anime/${p.anilistId || String(p.id).replace(/^al/, '')}`
  : String(p.type).startsWith('manga') ? `#/manga/${p.anilistId || String(p.id).replace(/^mg(jc?)?/, '')}` : `#/title/${p.type === 'movie' ? 'movie' : 'series'}/${p.id}`)
const pageButton = (p) => `<a class="forget to-page" href="${pageOf(p)}" aria-label="Go to the page for ${esc(p.name)}" title="Go to the page">${icons.info}</a>`
// The × that takes something out of Continue watching (shown on hover).
const forgetButton = (p) => `<button class="forget" data-action="forget" data-id="${esc(p.id)}" data-name="${esc(p.name)}" aria-label="Remove ${esc(p.name)} from Continue watching" title="Remove from Continue watching">${icons.close}</button>`

function posterCard(item, { tag, sub, pct, removable } = {}) {
  const href = item.type === 'anime' ? `#/anime/${item.anilistId || String(item.id).replace(/^al/, '')}`
    : item.type === 'manga' ? `#/manga/${item.anilistId || String(item.id).replace(/^mg/, '')}` : `#/title/${item.type}/${item.id}`
  if (removable) return `<div class="removable">${posterCard(item, { tag, sub, pct })}${forgetButton(item)}</div>`
  return `<a class="poster" href="${href}">
    <div class="art" ${bg(item.poster)}>
      <div class="play"><span>${icons.play}</span></div>
      ${pct ? `<div class="bar"><i style="width:${Math.round(pct * 100)}%"></i></div>` : ''}
      ${tag ? `<span class="tag ${tag === 'On your PC' ? 'saved' : ''}">${esc(tag)}</span>` : ''}
      ${item.rating && !tag ? `<span class="score">${esc(item.rating)}</span>` : ''}
    </div>
    <span class="title" title="${esc(item.name)}">${esc(item.name)}</span>
    ${sub ? `<span class="sub">${esc(sub)}</span>` : ''}
  </a>`
}

const kindTag = (type) => ({ series: 'Show', anime: 'Anime', manga: 'Manga' }[type] || 'Movie')

export function resumeCard(p) {
  const line = p.type === 'movie' ? `<b>Movie <span>- ${esc(p.name)}</span></b>`
    : p.type === 'manga' ? `<b>Chapter ${p.episode}</b>` : p.type === 'manga-raw' ? `<b>Volume ${p.episode} <span>- Japanese</span></b>`
    : `<b>Episode ${p.episode} <span>- ${esc(p.episodeName || p.name)}</span></b>`
  const badge = p.type === 'series' ? episodeLabel(p.season, p.episode) : p.type === 'anime' ? `Episode ${p.episode}` : p.type === 'manga' ? `Chapter ${p.episode}` : p.type === 'manga-raw' ? `第${p.episode}巻` : ''
  return `<div class="removable"><a class="resume" href="#" data-action="resume" data-id="${esc(p.id)}">
    <div class="shot" ${bg(p.background || p.poster)}>
      ${badge ? `<span class="ep">${badge}</span>` : ''}
      <div class="play"><span>${icons.play}</span></div>
      <div class="bar"><i style="width:${Math.round((p.position / (p.duration || 1)) * 100)}%"></i></div></div>
    <span class="name">${esc(p.name)}</span>
    <div class="line">${line}<small>${p.upNext ? 'Up next' : p.type.startsWith('manga') ? `Page ${p.position} of ${p.duration}` : minutesLeft(p)}</small></div>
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
    : p.type === 'manga' ? `Chapter ${p.episode}` : p.type === 'manga-raw' ? `Volume ${p.episode} (Japanese)` : 'Movie', p.upNext ? 'Up next' : p.type.startsWith('manga') ? `Page ${p.position} of ${p.duration}` : minutesLeft(p)],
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

function showSlide(n) {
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
    words.style.animation = 'rise .45s ease-out both'
  }
}
setInterval(() => {
  if (current.slides?.length > 1 && !document.getElementById('player-root').innerHTML) showSlide(current.slide + 1)
}, 9000)

const skeleton = `<div class="skeleton skeleton-hero"></div><div class="content">
  <div class="skeleton skeleton-line"></div>
  <div class="posters">${'<div class="skeleton skeleton-poster"></div>'.repeat(7)}</div></div>`

// What's part-way through, plus the next episode of shows whose last-watched episode is finished.
export const unfinished = (list) => list
  .filter((p) => (!p.finished && (String(p.type).startsWith('manga') ? p.position >= 1 : p.position > 5)) || (p.finished && p.next))
  .map((p) => (p.finished ? { ...p, ...p.next, position: 0, upNext: true } : p))

const popularSlides = (movies, shows) => [...movies.slice(0, 3), ...shows.slice(0, 2)].filter((m) => m.background).map((m) => ({
  over: 'Popular right now', title: m.name, background: m.background, logo: m.logo, score: m.rating,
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
const SCREEN_GENRES = named(['Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Sport', 'Thriller', 'War', 'Western'])
const SHARED_GENRES = named(['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller'])
const LIST_STATUS = [['RELEASING', 'Airing'], ['FINISHED', 'Finished'], ['NOT_YET_RELEASED', 'Upcoming'], ['HIATUS', 'On hiatus'], ['CANCELLED', 'Cancelled']]
const ANILIST_SORT = [['POPULARITY_DESC', 'Most popular'], ['SCORE_DESC', 'Top rated'], ['TRENDING_DESC', 'Trending'], ['START_DATE_DESC', 'Newest'], ['START_DATE', 'Oldest'], ['TITLE_ROMAJI', 'A to Z']]
const FILTERS = {
  home: [
    { key: 'kind', label: 'Everything', options: [['anime', 'Anime'], ['manga', 'Manga'], ['movies', 'Movies'], ['shows', 'Shows']] },
    { key: 'genre', label: 'Genre', options: SHARED_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
  ],
  anime: [
    { key: 'genre', label: 'Genre', options: ANIME_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'season', label: 'Season', options: [['WINTER', 'Winter'], ['SPRING', 'Spring'], ['SUMMER', 'Summer'], ['FALL', 'Fall']] },
    { key: 'format', label: 'Format', options: [['TV', 'TV'], ['MOVIE', 'Movie'], ['OVA', 'OVA'], ['ONA', 'ONA'], ['SPECIAL', 'Special'], ['TV_SHORT', 'TV short']] },
    { key: 'status', label: 'Status', options: LIST_STATUS },
    { key: 'sort', label: 'Order', options: ANILIST_SORT },
  ],
  manga: [
    { key: 'genre', label: 'Genre', options: ANIME_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'format', label: 'Format', options: [['MANGA', 'Manga'], ['NOVEL', 'Light novel'], ['ONE_SHOT', 'One-shot']] },
    { key: 'country', label: 'Country', options: [['JP', 'Japan (manga)'], ['KR', 'Korea (manhwa)'], ['CN', 'China (manhua)']] },
    { key: 'status', label: 'Status', options: LIST_STATUS },
    { key: 'sort', label: 'Order', options: ANILIST_SORT },
  ],
  movies: [
    { key: 'kind', label: 'Movies and shows', options: [['movies', 'Movies'], ['shows', 'Shows']] },
    { key: 'genre', label: 'Genre', options: SCREEN_GENRES },
    { key: 'year', label: 'Year', options: YEARS },
    { key: 'sort', label: 'Order', options: [['rating', 'Top rated'], ['newest', 'Newest']] },
  ],
}
const filtersFor = (tab) => (extraTabs[tab] ? extraTabs[tab].filters?.() || [] : FILTERS[tab] || [])
const filtersOn = (tab, params) => filtersFor(tab).some((f) => params.get(f.key))
function filterBar(tab, params) {
  const list = filtersFor(tab)
  if (!list.length) return ''
  return `<div class="filter-bar" data-tab="${tab}">${list.map((f) => {
    const value = params.get(f.key) || ''
    return `<label class="filter ${value ? 'on' : ''}"><span class="sr">${esc(f.label)}</span><select id="filter-${tab}-${f.key}" data-filter="${f.key}">
      <option value="">${esc(f.label)}</option>${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
  }).join('')}${filtersOn(tab, params) ? '<button class="filter-clear" data-action="filters-clear">Clear filters</button>' : ''}</div>`
}
// The address for a tab with words and filters (only the ones picked).
function searchHash(tab, q, values) {
  const p = new URLSearchParams()
  if (q) p.set('q', q)
  for (const f of filtersFor(tab)) if (values[f.key]) p.set(f.key, values[f.key])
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

const searchBox = (tab, q = '', params = new URLSearchParams()) => `<form class="search top-search" data-form="search" data-tab="${tab}" role="search">${icons.search}
  <input name="q" aria-label="${searchText(tab)}" placeholder="${searchText(tab)}" value="${esc(q)}" autocomplete="off" spellcheck="false"></form>${filterBar(tab, params)}`

async function searchPage(tab, q, params = new URLSearchParams()) {
  if (extraTabs[tab]) return extraTabs[tab].searchPage(q, params)
  const enc = encodeURIComponent(q)
  const kind = params.get('kind') || ''
  // Which lists to look in: the tab's own (Home: all), narrowed by the kind filter.
  const want = (k) => (tab === 'home' || tab === k || (tab === 'movies' && (k === 'movie' || k === 'series')))
    && (!kind || kind === k || (kind === 'movies' && k === 'movie') || (kind === 'shows' && k === 'series'))
  const pick = (keys) => keys.filter((k) => params.get(k)).map((k) => `&${k}=${encodeURIComponent(params.get(k))}`).join('')
  const none = Promise.resolve([])
  let [animeFound, mangaFound, movies, shows] = await Promise.all([
    want('anime') ? api(`/api/anime/browse?search=${enc}${pick(['genre', 'year', 'season', 'format', 'status', 'sort'])}`).catch(() => []) : none,
    want('manga') ? api(`/api/manga/browse?search=${enc}${pick(['genre', 'year', 'format', 'country', 'status', 'sort'])}`).catch(() => []) : none,
    want('movie') ? api(`/api/catalog?type=movie&search=${enc}${pick(['genre', 'year', 'sort'])}`).catch(() => []) : none,
    want('series') ? api(`/api/catalog?type=series&search=${enc}${pick(['genre', 'year', 'sort'])}`).catch(() => []) : none,
  ])
  // Ones with a poster come first (the order is otherwise kept).
  const withArtFirst = (items) => [...items].sort((a, b) => Number(!a.poster) - Number(!b.poster))
  const row = (title, items, card) => (items.length
    ? `<section class="section"><div class="section-head"><h2>${title} <span class="count">${items.length}</span></h2></div><div class="posters">${withArtFirst(items).map(card).join('')}</div></section>` : '')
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
  // Oldest first, unless an order was picked in the filters (then it's kept as it came).
  const byYear = (list) => (params.get('sort') ? list : [...list].sort((a, b) => (yearOf(a.year) || 9999) - (yearOf(b.year) || 9999)))
  const kinds = (list, groups) => groups.map(([title, formats]) => [title, byYear(list.filter((m) => formats.includes(m.format || 'OTHER')))])
  const animeSub = (m) => [m.year, m.format === 'MOVIE' || !m.episodes ? '' : `${m.episodes} episode${m.episodes === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
  const mangaSub = (m) => [m.year, m.chapters ? `${m.chapters} chapters` : ''].filter(Boolean).join(' · ')
  const animeKinds = kinds(animeFound, [['Anime series', ['TV', 'TV_SHORT']], ['Anime movies', ['MOVIE']], ['Anime specials & OVAs', ['OVA', 'ONA', 'SPECIAL', 'MUSIC', 'OTHER']]])
  const mangaKinds = kinds(mangaFound, [['Manga', ['MANGA', 'OTHER']], ['Light novels', ['NOVEL']], ['One-shots', ['ONE_SHOT']]])
  const rows = [
    ...animeKinds.map(([title, list]) => [hit(list), row(title, list, (m) => (m.catalogue ? posterCard(m, { sub: yearOf(m.year) || '' }) : anime.animeCard(m, { sub: animeSub(m) })))]),
    ...mangaKinds.map(([title, list]) => [hit(list), row(title, list, (m) => manga.mangaCard(m, { sub: mangaSub(m) }))]),
    [hit(movies), row('Movies', movies, (m) => posterCard(m, { sub: m.year }))],
    [hit(shows), row('Shows', shows, (m) => posterCard(m, { sub: m.year }))],
  ]
  const results = rows.map((r, i) => [...r, i]).sort((a, b) => a[0] - b[0] || a[2] - b[2]).map((r) => r[1]).join('')
  return `<div class="content search-results">${results || `<p class="empty">${q ? `Nothing found for “${esc(q)}”.` : 'Nothing matches these filters.'}</p>`}</div>`
}

// ----- Pages -----

const pages = {
  async home() {
    const [progress, movies, shows, popularAnime, animeHome] = await Promise.all([
      api('/api/progress'), api('/api/catalog?type=movie'), api('/api/catalog?type=series'), api('/api/anime/browse').catch(() => []),
      api('/api/anime/home').catch(() => null),
    ])
    const going = unfinished(progress)
    // AniList shows with a new episode waiting, except ones already in Continue watching.
    const upNext = anime.waiting(animeHome?.list, animeHome?.hiddenNext).filter((m) => !going.some((p) => p.id === `al${m.id}`))
    // The banner: what you're watching first, then what's popular.
    let html = hero([...continueSlides(going), ...popularSlides(movies, shows)].slice(0, 6))
    html += '<div class="content">'
    // Home has everything, so it's split up: what you're watching, then what you're reading.
    const watching = going.filter((p) => !String(p.type).startsWith('manga'))
    const reading = going.filter((p) => String(p.type).startsWith('manga'))
    if (watching.length) html += `<section class="section"><div class="section-head"><h2>Continue watching</h2></div>${continueRow(watching)}</section>`
    if (reading.length) html += `<section class="section"><div class="section-head"><h2>Continue reading</h2></div>${continueRow(reading)}</section>`
    if (upNext.length) html += `<section class="section"><div class="section-head"><h2>Up next</h2></div><div class="resume-row">${upNext.slice(0, 6).map((m) => anime.upNextCard(m, animeHome.onDisk)).join('')}</div></section>`
    if (popularAnime.length) html += `<section class="section"><div class="section-head"><h2>Popular anime</h2></div><div class="posters">${popularAnime.slice(0, 14).map((m) => anime.animeCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular movies</h2></div><div class="posters">${movies.slice(0, 14).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular shows</h2></div><div class="posters">${shows.slice(0, 14).map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    return html + '</div>'
  },

  async movies() {
    const [progress, jobs, movies, shows, found] = await Promise.all([
      api('/api/progress'), api('/api/jobs'), api('/api/catalog?type=movie'), api('/api/catalog?type=series'), api('/api/local').catch(() => []),
    ])
    const going = unfinished(progress).filter((p) => p.type === 'movie' || p.type === 'series')
    // One poster per title you've downloaded, even if several episodes are saved.
    const saved = new Map()
    for (const j of jobs) if (j.mode === 'download' && j.done && (j.kind === 'movie' || j.kind === 'series') && j.meta?.id && !saved.has(j.meta.id)) saved.set(j.meta.id, j.meta)
    for (const m of found) if (!saved.has(m.id)) saved.set(m.id, m)
    let html = hero([...continueSlides(going), ...popularSlides(movies, shows)].slice(0, 6)) + '<div class="content">'
    html += continueRow(going)
    if (saved.size) {
      html += `<section class="section"><div class="section-head"><h2>On your PC <span class="count">${saved.size}</span></h2></div>
        <div class="posters">${[...saved.values()].map((m) => posterCard(m, { tag: 'On your PC' })).join('')}</div></section>`
    }
    html += `<section class="section"><div class="section-head"><h2>Popular movies</h2></div><div class="posters">${movies.map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
    html += `<section class="section"><div class="section-head"><h2>Popular shows</h2></div><div class="posters">${shows.map((m) => posterCard(m, { sub: m.year })).join('')}</div></section>`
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
        <button class="btn" data-action="external" data-url="https://letterboxd.com/imdb/${esc(id)}/">Letterboxd</button>
      </div>`
    } else {
      const seasons = [...new Set(meta.episodes.map((e) => e.season))]
      const p = current.progress
      const season = Number(params.get('season')) || (p?.season) || seasons[0] || 1
      current.season = season
      html += `<div class="seasons" role="tablist">${seasons.map((s) => `<button role="tab" aria-selected="${s === season}" class="${s === season ? 'on' : ''}" data-action="season" data-season="${s}">Season ${s}</button>`).join('')}</div>`
      html += `<div class="buttons"><button class="btn small" data-action="download-season" data-season="${season}">${icons.download}Download season ${season}</button></div>`
      const inSeason = meta.episodes.filter((e) => e.season === season)
      html += inSeason.length > 26 ? `<div class="chapter-grid">${inSeason.map((e) => episodeTile(e, p)).join('')}</div>` : `<div class="episodes">${inSeason.map((e) => episodeCard(e, p)).join('')}</div>`
    }
    return html + '</div>'
  },

  async downloads() {
    const jobs = (await api('/api/jobs')).filter((j) => j.mode === 'download')
    return `<div class="content"><h1 class="page-title">Downloads</h1>
      <div class="sources" id="download-list">${downloadList(jobs)}</div></div>`
  },

  async settings() {
    const [s, miner, al] = await Promise.all([api('/api/settings'), api('/api/miner'), api('/api/anilist/account')])
    const folder = (kind, label) => `<div class="setting"><div class="label"><b>${label}</b><span>${esc(s.folders[kind])}</span></div>
      <button class="btn small" data-action="folder" data-kind="${kind}">Change</button></div>`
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
      <section class="section"><div class="section-head"><h2>AniList</h2></div>${anilistBox}</section>
      <section class="section"><div class="section-head"><h2>Anime on your PC</h2></div>
        <div class="setting"><div class="label"><b>${al.libraryEpisodes} episode${al.libraryEpisodes === 1 ? '' : 's'} on your PC</b></div>
          ${al.seanime ? '<button class="btn small" data-action="seanime-import">Bring in episodes from Seanime</button>' : ''}</div></section>
      <section class="section"><div class="section-head"><h2>Japanese subtitles for anime</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>Japanese subtitles come from Jimaku${s.jimakuKey ? ', using your key' : ''}</b>
          <span>${s.jimakuKey ? 'Anime pages show which episodes have them; every episode gets them in the player.' : 'No key needed. A free Jimaku key is optional: make an account at jimaku.cc and paste the API key from your account page here.'}</span></div>
          <div class="buttons">${s.jimakuKey ? '' : '<button class="btn small" data-action="external" data-url="https://jimaku.cc/login">Open Jimaku</button>'}
          <input class="field" name="jimaku-key" placeholder="${s.jimakuKey ? 'Key saved' : 'Jimaku key'}" aria-label="Jimaku key">
          <button class="btn small primary" data-action="jimaku-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Metacritic scores</h2></div>
        <div class="setting"><div class="label" style="flex:1 1 420px"><b>${s.omdbKey ? 'Metacritic scores are on' : 'Add a free OMDb key to show Metacritic scores'}</b>
          ${s.omdbKey ? '' : '<span>Get one at omdbapi.com (free, sent by email), then paste it here.</span>'}</div>
          <div class="buttons">${s.omdbKey ? '' : '<button class="btn small" data-action="external" data-url="https://www.omdbapi.com/apikey.aspx">Get a key</button>'}
          <input class="field" name="omdb-key" placeholder="${s.omdbKey ? 'Key saved' : 'OMDb key'}" aria-label="OMDb key">
          <button class="btn small primary" data-action="omdb-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Download folders</h2></div>
        ${folder('anime', 'Anime')}${folder('movies', 'Movies &amp; Shows')}${folder('manga', 'Manga')}</section>
      <section class="section"><div class="section-head"><h2>Quality</h2></div>
        <div class="setting"><div class="label"><b>What Play picks</b></div>
          <div class="seasons" role="radiogroup" aria-label="What Play picks">${[['1080', '1080p'], ['4k', '4K'], ['720', '720p'], ['small', 'Smallest file']].map(([q, label]) =>
            `<button role="radio" aria-checked="${s.quality === q}" class="${s.quality === q ? 'on' : ''}" data-action="quality" data-q="${q}">${label}</button>`).join('')}</div></div></section>
      <section class="section"><div class="section-head"><h2>Torrents</h2></div>
        <div class="setting"><div class="label"><b>Keep sharing finished downloads</b></div>
          <button class="switch" role="switch" aria-label="Keep sharing finished downloads" aria-checked="${s.keepSeeding}" data-action="seeding"></button></div></section>
      <section class="section"><div class="section-head"><h2>Discord</h2></div>
        <div class="setting"><div class="label"><b>Show what you're watching or reading on Discord</b>
          <span>${s.discord.appId ? (s.discord.on ? '<span id="discord-state">Checking Discord…</span>' : 'Off. Turn it on with the Discord button in the side bar.') : 'Set up once below, then use the Discord button in the side bar to turn it on or off.'}</span></div></div>
        <div class="setting" id="discord-app"><div class="label" style="flex:1 1 420px">
          <b>${s.discord.appId ? 'Application ID' : 'Discord needs an Application ID for Kotatsu (once)'}</b>
          <span>On Discord's developer site: New Application, name it Kotatsu, then copy the Application ID from General Information and paste it here.</span></div>
          <div class="buttons"><button class="btn small" data-action="external" data-url="https://discord.com/developers/applications">Open Discord developers</button>
          <input class="field" name="discord-app" inputmode="numeric" placeholder="Application ID" aria-label="Discord Application ID" value="${esc(s.discord.appId)}">
          <button class="btn small primary" data-action="discord-save">Save</button></div></div></section>
      <section class="section"><div class="section-head"><h2>Storage</h2></div>
        <div class="setting"><div class="label"><b>After you finish a download</b><span>Everything you finish goes to the Recycle Bin, downloaded or from your own folders: episodes and movies when you close the player, chapters when you move on to the next one, Japanese volumes after their last chapter.</span></div>
          <div class="seasons" role="radiogroup" aria-label="After you finish a download">${[['keep', 'Keep it'], ['delete', 'Delete it']].map(([v, label]) =>
            `<button role="radio" aria-checked="${s.afterFinish === v}" class="${s.afterFinish === v ? 'on' : ''}" data-action="after-finish" data-v="${v}">${label}</button>`).join('')}</div></div>
        <div class="setting"><div class="label"><b>Cache</b><span id="cache-size">Working it out…</span></div>
          <button class="btn small" data-action="clear-cache">Clear cache</button></div></section>
      <section class="section"><div class="section-head"><h2>Anki Card Miner</h2></div>
        <div class="setting"><div class="label"><b><span class="dot ${miner.connected ? 'on' : ''}"></span>${miner.connected ? 'Connected' : 'Not open'}</b></div></div></section>
    </div>`
  },
}

// A long season: small numbered tiles (click to play), like anime and manga chapters.
function episodeTile(e, p) {
  const watching = p && p.season === e.season && p.episode === e.episode && !p.finished
  const done = p && (p.season > e.season || (p.season === e.season && (p.episode > e.episode || (p.episode === e.episode && p.finished))))
  const next = p ? (p.finished ? p.next?.videoId === e.id : watching) : e.episode === 1
  const local = current.meta?.onPC?.includes(e.id)
  return `<button class="ch-tile ${done ? 'seen' : ''} ${next ? 'next' : ''}" data-action="play" data-video="${esc(e.id)}" title="Episode ${e.episode}${e.name ? ` · ${esc(e.name)}` : ''}${done ? ' · Watched' : ''}"><b>${e.episode}</b>${local ? '<i class="on-pc" aria-hidden="true"></i>' : ''}</button>`
}

function episodeCard(e, p) {
  const watching = p && p.season === e.season && p.episode === e.episode && !p.finished
  const done = p && (p.season > e.season || (p.season === e.season && (p.episode > e.episode || (p.episode === e.episode && p.finished))))
  const local = current.meta?.onPC?.includes(e.id)
  return `<div class="episode ${done ? 'seen' : ''}">
    <button class="shot" ${bg(e.thumbnail)} data-action="sources" data-video="${esc(e.id)}" aria-label="Choose a source for episode ${e.episode}">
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
  const isManga = j.kind === 'manga' && !j.meta?.japanese
  const isRaw = Boolean(j.meta?.japanese)
  // Inside a group the show's name is already above, so just the episode / chapter / volume.
  const name = inGroup ? (j.meta?.chapter != null ? `Chapter ${j.meta.chapter}` : j.meta?.volume ? `Volume ${j.meta.volume}`
      : `Episode ${j.meta?.episode}${j.meta?.episodeName ? ` · ${j.meta.episodeName}` : ''}`)
    : j.meta?.season ? `${j.meta.name} · ${episodeLabel(j.meta.season, j.meta.episode)}`
    : isManga ? `${j.meta.name} · Chapter ${j.meta.chapter}`
    : isRaw ? `${j.meta.name} · ${j.meta.volume ? `Volume ${j.meta.volume}` : 'Every volume'} (Japanese)`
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
        <button class="btn small" data-action="show-file" data-path="${esc(j.filePath)}">Show in folder</button>`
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
const lastSearch = {} // tab -> its last search address
const searchCache = new Map() // search address -> { html, at }

async function show() {
  if (current.hash && current.hash !== location.hash) {
    visits.set(current.hash, { top: page.scrollTop, rows: [...page.querySelectorAll('.slides')].map((r) => r.scrollLeft) })
  }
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
  const searching = searchable && (q || filtersOn(name, params))
  if (searching) lastSearch[name] = hash
  else if (searchable) delete lastSearch[name]
  const cached = searching && !extra && searchCache.get(hash)?.at > Date.now() - 600000 ? searchCache.get(hash).html : null
  const draw = searching
    ? async () => cached ?? searchPage(name, q, params).then((h) => { if (!extra) searchCache.set(hash, { html: h, at: Date.now() }); return h })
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
    html = await draw(params, rest)
    if (searchable) html = searchBox(searchable, q, params) + html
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
  makeCarousels(page)
  const back = searching && visits.get(hash)
  if (back) {
    page.scrollTop = back.top
    page.querySelectorAll('.slides').forEach((r, i) => { r.scrollLeft = back.rows[i] || 0 })
  } else page.scrollTop = draw === pages.title && current.drawn === pathPart ? scroll : 0
  if (searchable && q && !back) page.querySelector('.top-search input')?.focus({ preventScroll: true })
  const cacheLabel = page.querySelector('#cache-size')
  if (cacheLabel) api('/api/cache').then((r) => { cacheLabel.textContent = cacheText(r.bytes) }).catch(() => {})
  const discordState = page.querySelector('#discord-state')
  if (discordState) api('/api/discord').then((r) => { discordState.textContent = r.connected ? 'Connected to Discord' : "Discord isn't open, or the Application ID is wrong" }).catch(() => {})
}

// Rows that slide sideways, like Seanime's: one line of cards, with arrows when there are more than fit.
// Every row of cards on the tabs (Continue watching, Up next, Popular…), not grids like Your list or search results.
export function makeCarousels(root) {
  const rows = [...root.querySelectorAll('.resume-row, .section > .posters')]
    .filter((row) => !row.closest('.carousel') && !row.closest('.list-section'))
  for (const row of rows) {
    const wrap = document.createElement('div')
    wrap.className = 'carousel'
    row.before(wrap)
    wrap.append(row)
    row.classList.add('slides')
    wrap.insertAdjacentHTML('beforeend', `<button class="slide-arrow prev" aria-label="Back" hidden>${icons.back}</button><button class="slide-arrow next" aria-label="More" hidden>${icons.back}</button>`)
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
  if (onPC && !chosen) {
    const { key } = await api('/api/local/open', { videoId, meta: info })
    const resumeAt = saved?.videoId === videoId && !saved.finished ? saved.position : 0
    return openPlayer({ key, info, stream: null, resumeAt, next: nextVideo(videoId), otherSource: () => showSources(videoSources(videoId)), onClose: () => show() })
  }
  let stream = chosen
  // Resuming uses the same source as last time, so the spot matches.
  if (!stream && mode === 'stream' && saved?.videoId === videoId && saved.stream) stream = saved.stream
  if (!stream) {
    const { best } = await api(`/api/streams?type=${info.type}&id=${encodeURIComponent(videoId)}`)
    if (!best) return toast('No sources found for this one.', 'bad')
    stream = best
  }
  const { key } = await api('/api/open', {
    ...stream, title: info.name, kind: info.type, mode, meta: info,
  })
  if (mode === 'download') {
    toast(`Downloading ${info.episode ? `${info.name} ${episodeLabel(info.season, info.episode)}` : info.name}`, 'good')
    updateBadge()
    return
  }
  const resumeAt = saved?.videoId === videoId && !saved.finished ? saved.position : 0
  openPlayer({ key, info, stream, resumeAt, next: nextVideo(videoId), otherSource: () => showSources(videoSources(videoId)), onClose: () => show() })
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
  document.getElementById('drawer-root')?.remove()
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
    else if (a.action === 'anime-next') await anime.playAnime(a.id, a.episode)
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
      document.getElementById('drawer-root')?.remove()
      await manga.openReader(a.id, a.chapter, a.page, a.lang === 'ja' ? 'ja' : 'en')
    } else if (a.action === 'raw-read') await manga.openReader(current.manga.id, a.volume, 1, true)
    else if (a.action === 'raw-download') {
      await manga.downloadRaw(a.volume)
      updateBadge()
      el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    } else if (a.action === 'raw-download-all' || a.action === 'raw-download-bundle') {
      await manga.downloadRaw(a.action === 'raw-download-all' ? 'all' : 'bundle')
      updateBadge()
    } else if (a.action === 'chapter-range') manga.showRange(a.range)
    else if (a.action === 'episode-range') anime.showEpisodeRange(a.range)
    else if (a.action === 'manga-download-panel') manga.downloadPanel()
    else if (a.action === 'manga-download') {
      await manga.downloadChapters([Number(a.chapter)])
      updateBadge()
      el.outerHTML = '<span class="dl" title="Downloading" style="color:#7EE2A0">✓</span>'
    } else if (a.action === 'manga-download-all' || a.action === 'manga-download-unread') {
      document.getElementById('drawer-root')?.remove()
      await manga.downloadChapters(manga.missingChapters(a.action === 'manga-download-unread'))
      updateBadge()
    }
    else if (a.action === 'download-tab') anime.downloadTab(a.tab)
    else if (a.action === 'anime-audio') {
      try { localStorage.setItem(`audio:${current.anime.id}`, a.audio) } catch { /* private window */ }
      el.parentElement.querySelectorAll('button').forEach((b) => { const on = b === el; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) })
      page.classList.toggle('english-audio', a.audio === 'en') // the Japanese subtitles chip only shows with Japanese audio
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
        if (p.type === 'anime') return await anime.playAnime(p.anilistId, p.next.episode)
        if (p.type === 'manga') return await manga.openReader(p.anilistId, p.next.episode, 1, String(p.id).startsWith('mgjc') ? 'ja' : 'en')
        current.meta = await api(`/api/meta?type=${p.type}&id=${p.id}`)
        current.progress = p
        return await start(p.next.videoId, 'stream')
      }
      if (p.type === 'anime') return await anime.resumeAnime(p)
      if (p.type === 'manga') return await manga.openReader(p.anilistId, p.episode, p.position, String(p.id).startsWith('mgjc') ? 'ja' : 'en')
      if (p.type === 'manga-raw') return await manga.openReader(p.anilistId, p.episode, p.position, true)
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
    else if (a.action === 'play-download') {
      const j = (await api('/api/jobs')).find((x) => x.key === a.key)
      if (j.meta?.japanese) return location.hash = `#/manga/${j.meta.anilistId}?lang=ja`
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
      toast(r.queued ? `Downloading ${r.queued} episode${r.queued === 1 ? '' : 's'} of season ${a.season}` : 'Every episode of this season is already on your PC or downloading', r.queued ? 'good' : '')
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
    } else if (a.action === 'forget') {
      await api('/api/progress/remove', { id: a.id })
      toast(`Removed ${a.name} from Continue watching`, 'good')
      show()
    }
  } catch (error) {
    toast(error.message, 'bad')
  }
})

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form="search"]')
  if (!form) return
  event.preventDefault()
  location.hash = searchHash(form.dataset.tab, form.q.value.trim(), filterValues(form.dataset.tab))
})
// Picking a filter lists what fits straight away (with the words typed, if any).
document.addEventListener('change', (event) => {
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
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.getElementById('drawer-root')) {
    event.preventDefault()
    closeSources()
  } else if (event.altKey && event.key === 'ArrowLeft' && !playerOpen()) {
    event.preventDefault()
    history.back()
  }
})
document.addEventListener('mouseup', (event) => {
  if (event.button === 3 && !playerOpen()) {
    event.preventDefault()
    if (document.getElementById('drawer-root')) closeSources()
    else history.back()
  }
})
window.addEventListener('hashchange', closeSources)
// A tab in the side bar goes back to that tab's search if you left one open; clicking it again clears the search.
document.querySelector('.rail').addEventListener('click', (event) => {
  const link = event.target.closest('a[data-tab]')
  const saved = link && lastSearch[link.dataset.tab]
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
    if (el.dataset.change === 'raw-pack') manga.showPack(Number(el.value))
  } catch (error) {
    toast(error.message, 'bad')
  }
})

// A local add-on, if there is one (see addTab). Kotatsu works the same without it.
import('./private.js').catch(() => {})
