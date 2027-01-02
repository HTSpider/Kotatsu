// The Manga tab, manga pages and the reader. Your AniList manga list, chapters from Mangapill / MangaBuddy / MangaDex,
// and chapters you've downloaded to read offline.
import { api, esc, toast, bg, hero, current, unfinished, continueRow, recommended, recommendedRow, discoverRows, discoverHtml, kindPills as appKindPills, pageKind, goingOfKind, kindRows, makeCarousels } from './app.js'
import { icons } from './icons.js'
import { closeDrawer } from './motion.js'
import { novelSection, webNovelPage, webNovelLink } from './novel.js'
import { isPhone } from './phone.js'
import { isOpen, picker, setOpen } from './words.js'
import { chapterWords } from './mangawords.js'
import * as grammar from './grammar.js'
import { partFor } from './goal.js'
import { fact, loadKnown, menu, paintKnown, setKnown, showWordsButton, titleBody, titleHero, wordsHere } from './titlepage.js'

const LISTS = [['CURRENT', 'Reading'], ['PLANNING', 'Planning'], ['COMPLETED', 'Completed'], ['PAUSED', 'Paused'], ['DROPPED', 'Dropped'], ['REPEATING', 'Rereading']]
const FORMATS = { MANGA: 'Manga', NOVEL: 'Light novel', ONE_SHOT: 'One shot' }
const STATUS = { FINISHED: 'Finished', RELEASING: 'Ongoing', NOT_YET_RELEASED: 'Upcoming', CANCELLED: 'Cancelled', HIATUS: 'On hiatus' }
const KIND = { JP: 'Manga', KR: 'Manhwa', CN: 'Manhua', TW: 'Manhua' }
const score = (m) => (m.score ? (m.score / 10).toFixed(1) : '')
const chapterText = (n) => `Chapter ${n}`

export function mangaCard(m, { sub, pct, saved } = {}) {
  return `<a class="poster" href="#/manga/${m.id}">
    <div class="art" ${bg(m.poster)}>
      <div class="play"><span>${icons.manga}</span></div>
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
     <div class="posters">${items.map((m) => mangaCard(m, opts(m))).join('')}</div></section>`
  : '')

// ----- The Manga tab -----

// The main kinds (manga, manhwa, manhua, light novels): pills shared with the other tabs, in app.js.
export const kindPills = (params) => appKindPills('manga', params)

export async function mangaPage(params) {
  // A pill picked (Manhwa, Light novels...): the same page with that kind only, and its own Popular and genre rows.
  const kind = pageKind('manga', params)
  const fits = kind ? kind.fits : () => true
  const [data, forYou, discover, rows] = await Promise.all([api('/api/manga/home'), recommended(['manga']), discoverRows('manga', kind), kind ? kindRows('manga', kind) : null])
  const list = (data.list || []).filter(fits)
  // Your list opens on Reading / Watching, or the first tab with something in it (a kind may have nothing there).
  const listName = params.get('list') || (list.some((m) => m.list.status === 'CURRENT' || m.list.status === 'REPEATING') ? 'CURRENT' : list[0]?.list.status || 'CURRENT')
  const reading = list.filter((m) => m.list.status === 'CURRENT' || m.list.status === 'REPEATING')
  // What you've read most recently in Kotatsu (the same row as Home's, manga only), including the next chapter after one you finished.
  const going = await goingOfKind('manga', kind, unfinished(await api('/api/progress').catch(() => [])).filter((p) => p.type === 'manga' || p.type === 'manga-raw' || p.type === 'manga-novel' || p.type === 'manga-webnovel'),
    [...(data.list || []), ...data.library, ...data.trending, ...data.popular])
  const slides = (reading.length ? reading : rows ? rows.popular : data.trending).filter((m) => m.background).slice(0, 5).map((m) => (reading.length
    ? {
        over: 'Continue reading', title: m.name, background: m.background,
        chips: [chapterText(m.list.progress + 1), m.chapters ? `${m.list.progress} of ${m.chapters} read` : `${m.list.progress} read`],
        button: `<button class="btn primary" data-action="manga-read" data-id="${m.id}" data-chapter="${m.list.progress + 1}">${icons.manga}Read chapter ${m.list.progress + 1}</button>`,
      }
    : {
        over: 'Popular', title: m.name, background: m.background, score: score(m),
        chips: [m.format === 'NOVEL' ? FORMATS.NOVEL : KIND[m.country] || 'Manga', m.year, ...m.genres.slice(0, 2)].filter(Boolean),
        button: `<a class="btn primary" href="#/manga/${m.id}">${icons.manga}Read</a>`,
      }))
  let html = hero(slides.length ? slides : [{ over: 'Manga', title: 'Manga' }])
  html += `<div class="content">${kindPills(params)}`
  if (!data.account.loggedIn) {
    html += `<div class="setting"><div class="label"><b>Log in with AniList to see your lists and keep your progress in sync</b></div>
      <a class="btn small primary" href="#/settings">Log in</a></div>`
  }
  html += continueRow(going)
  if (list.length) {
    // Rereading / rewatching counts as reading / watching: one tab for both (AniList keeps them apart).
    const tabOf = (status) => (status === 'REPEATING' ? 'CURRENT' : status)
    const tabNow = tabOf(listName)
    const TABS = LISTS.filter(([s]) => s !== 'REPEATING')
    const counts = Object.fromEntries(TABS.map(([s]) => [s, list.filter((m) => tabOf(m.list.status) === s).length]))
    const shown = list.filter((m) => tabOf(m.list.status) === tabNow)
    html += `<section class="section list-section"><div class="section-head"><h2>Your list</h2></div>
      <div class="seasons" role="tablist">${TABS.filter(([s]) => counts[s] || s === 'CURRENT').map(([s, label]) => `<a role="tab" aria-selected="${s === tabNow}" class="pill ${s === tabNow ? 'on' : ''}" href="${kind ? kind.hash({ list: s }) : `#/manga?list=${s}`}">${label} <small>${counts[s]}</small></a>`).join('')}</div>
      ${shown.length ? `<div class="posters">${shown.map((m) => mangaCard(m, { sub: `${m.list.progress}${m.chapters ? ` / ${m.chapters}` : ''} chapter${(m.chapters || m.list.progress) === 1 ? '' : 's'}`, pct: m.chapters ? m.list.progress / m.chapters : 0, saved: Boolean(data.downloaded[m.id]) })).join('')}</div>` : '<p class="empty">Nothing here.</p>'}
    </section>`
  }
  html += grid('On your PC', data.library.filter(fits), (m) => ({ sub: `${data.downloaded[m.id].length} chapter${data.downloaded[m.id].length === 1 ? '' : 's'}`, saved: true }), true)
  html += recommendedRow(`Recommended ${kind ? kind.noun : 'manga'}`, forYou.manga.filter(fits))
  html += discoverHtml('manga', discover, 'top')
  if (rows) return html + rows.top + rows.genres + '</div>'
  html += grid('Popular manga', data.trending, (m) => ({ sub: [KIND[m.country] || 'Manga', m.year].filter(Boolean).join(' · ') }))
  html += grid('Popular manhwa', data.popular, (m) => ({ sub: [KIND[m.country] || 'Manga', m.year].filter(Boolean).join(' · ') }))
  html += discoverHtml('manga', discover, 'genres')
  return html + '</div>'
}

// ----- One manga -----

export async function mangaTitle(params, [id]) {
  if (String(id).startsWith('wn-')) return webNovelPage(String(id).slice(3))
  const source = params.get('source') || ''
  // English or Japanese, remembered for each manga.
  if (params.get('lang')) localStorage.setItem(`mangaLang:${id}`, params.get('lang'))
  const japanese = (params.get('lang') || localStorage.getItem(`mangaLang:${id}`)) === 'ja'
  const [m, settings] = await Promise.all([api(`/api/manga/${id}?lang=${japanese ? 'ja' : 'en'}${source ? `&source=${source}` : ''}`), api('/api/settings').catch(() => null)])
  current.manga = m
  const read = m.list?.progress || 0
  const chapters = m.chapterList
  const names = [m.english !== m.name && m.english, m.native].filter(Boolean)
  const head = titleHero({
    name: m.name, poster: m.poster, background: m.background, description: m.description,
    meta: [score(m) && fact(`★ ${score(m)}`), fact(m.year), fact(STATUS[m.status]), fact((m.format === 'NOVEL' ? FORMATS.NOVEL : KIND[m.country]) || FORMATS[m.format] || 'Manga'),
      m.volumes ? fact(`${m.volumes} volume${m.volumes === 1 ? '' : 's'}`) : m.chapters && fact(`${m.chapters} chapters`), fact(m.genres.slice(0, 3).join(', '))],
    about: `${names.length ? `<div class="people">${names.map((n) => `<span ${n === m.native ? 'lang="ja"' : ''}>${esc(n)}</span>`).join('')}</div>` : ''}${m.authors.length ? `<div class="people">By ${esc(m.authors.join(', '))}</div>` : ''}`,
    actions: `<span id="title-acts">${m.novel ? planButton(m) : mangaActions(m)}</span><span id="webnovel-link" hidden></span>`,
    side: m.novel ? '' : `<div class="seasons" role="group" aria-label="Language">
      <a class="pill ${japanese ? '' : 'on'}" ${japanese ? '' : 'aria-current="true"'} data-action="swap" href="#/manga/${m.id}?lang=en">English</a>
      <a class="pill ${japanese ? 'on' : ''}" ${japanese ? 'aria-current="true"' : ''} data-action="swap" href="#/manga/${m.id}?lang=ja" lang="ja" aria-label="Japanese">日本語</a></div>`,
  })
  // The novel it came from, read chapter by chapter (filled in once the site answers).
  webNovelLink(m)
  // Light novels: EPUB volumes and their chapters, read in the text reader (novel.js).
  if (m.novel) return head + titleBody(await novelSection(m) + relatedHtml(m))
  let html = ''
  if (m.volumesMode && m.splitting) {
    // Volumes being split into chapters: a progress card that updates by itself (the page isn't reloaded).
    html += splitCard(m)
    setTimeout(() => watchSplit(m), 0)
  }
  if (m.volumesMode) {
    if (!chapters.length && !m.splitting && !shelfOf(m).length) html += `<p class="empty">${m.noChapterSite ? 'No site has this manga\'s Japanese chapters. ' : ''}Download its volumes and Kotatsu splits them into chapters.</p>`
    html += `<div id="chapter-section">${volumeSection(m)}</div>`
    setTimeout(() => volumeCovers(m), 0)
  } else if (!m.source) html += `<p class="empty">This manga wasn't found on this source. Try another:</p>${sourceLinks(m)}`
  else if (m.chaptersProblem) html += `<p class="empty">Couldn't load the chapters: ${esc(m.chaptersProblem)}</p>${sourceLinks(m)}`
  else if (!chapters.length) html += `<p class="empty">This source has no chapters for it. Try another:</p>${sourceLinks(m)}`
  else html += `<div id="chapter-section">${chapterSection(m, chapters, read)}</div>`
  if (japanese && !m.volumesMode) {
    // Japanese volumes on your PC that aren't shown as chapters, if there are any (nothing shows otherwise).
    setTimeout(() => showVolumes(m), 0)
    html += '<div id="raws"></div>'
  }
  const words = isPhone ? null : wordsHere(settings)
  if (words) {
    loadKnown(m.id)
    setTimeout(showWords, 0)
  }
  return head + titleBody(html + relatedHtml(m), words, `<div class="seasons" id="words-kind" role="group" aria-label="Words in"><button data-action="words-kind" data-kind="volumes" hidden></button><button data-action="words-kind" data-kind="chapters" hidden></button><select id="words-part" data-change="words-part" aria-label="Volume or chapter"></select></div>`, grammar.sideTabs)
}

const sourceUrl = (m, key) => `#/manga/${m.id}?lang=${m.lang || 'en'}&source=${key}`
const sourceLinks = (m) => (m.sources.length ? `<div class="seasons">${m.sources.map((s) => `<a class="pill ${m.source?.source === s.key ? 'on' : ''}" data-action="swap" href="${sourceUrl(m, s.key)}">${esc(s.name)}</a>`).join('')}</div>` : '')
const planButton = (m) => {
  const planning = m.list?.status === 'PLANNING'
  return m.loggedIn && (!m.list || planning) ? `<button class="btn plan-btn" data-action="anilist-plan" data-id="${m.id}" data-name="${esc(m.name)}" aria-pressed="${planning}">${icons.plan}<span>${planning ? 'In Planning' : 'Plan'}</span></button>` : ''
}
// Read, Download, Plan and the … menu with where its chapters come from. Drawn again once volumes have been split.
function mangaActions(m) {
  const read = m.list?.progress || 0
  const next = m.chapterList.find((c) => c.number > read) || m.chapterList[0]
  return `${next ? `<button class="btn primary" data-action="manga-read" data-id="${m.id}" data-lang="${m.lang}" data-chapter="${next.number}">${icons.manga}${!read ? 'Read' : next.number > read ? `Read chapter ${next.number}` : 'Read from the start'}</button>` : ''}
    ${m.chapterList.length || m.volumesMode ? `<button class="btn ${next ? '' : 'primary'}" data-action="manga-download-panel">${icons.download}Download</button>` : ''}
    ${planButton(m)}
    ${menu('More', m.sources.length ? `<span class="pop-label">Chapters from</span>${m.sources.map((s) => `<a class="${m.source?.source === s.key ? 'on' : ''}" data-action="swap" href="${sourceUrl(m, s.key)}">${esc(s.name)}${m.source?.source === s.key ? icons.check : ''}</a>`).join('')}` : '')}`
}

// ----- Its Japanese volumes, and the chapters in the one you picked -----

const pickedVolume = new Map() // manga id -> the volume whose chapters are shown
const covers = new Map() // manga id -> { volume: picture }
const shelfOf = (m) => [...new Set([...(m.volumeList || []), ...m.chapterList.map((c) => c.volume)])].filter((v) => v > 0).sort((a, b) => a - b)
function volumeAt(m) {
  const shelf = shelfOf(m)
  const next = m.chapterList.find((c) => c.number > (m.list?.progress || 0))
  return [pickedVolume.get(m.id), next?.volume, shelf[0]].find((v) => shelf.includes(v))
}
function volumeSection(m) {
  const shelf = shelfOf(m)
  const read = m.list?.progress || 0
  const art = covers.get(m.id) || {}
  const last = Math.max(m.volumes || 0, m.nextVolume || 0, ...shelf, ...Object.keys(art).map(Number))
  const at = volumeAt(m)
  const all = last > 0 ? Array.from({ length: Math.floor(last) }, (_, i) => i + 1) : []
  for (const v of shelf) if (!all.includes(v)) all.push(v)
  all.sort((a, b) => a - b)
  const tile = (v) => {
    const here = shelf.includes(v)
    const inside = m.chapterList.filter((c) => c.volume === v)
    const done = inside.length && inside.every((c) => c.number <= read)
    const said = !here ? (v === m.nextVolume ? 'Add' : 'Not on PC') : done ? `${icons.check}Read` : inside.some((c) => c.number <= read) || (v === at && read) ? 'Reading' : 'On your PC'
    const does = here ? 'volume-pick' : v === m.nextVolume && !m.splitting ? 'raw-next' : 'manga-download-panel'
    return `<button class="vol ${here ? '' : 'off'}" data-action="${does}" data-volume="${v}" ${here ? `aria-pressed="${v === at}"` : ''} aria-label="Volume ${v}${here ? '' : ', not on your PC'}">
      <i ${bg(art[v] || m.poster)}></i><b>Volume ${v}</b><span>${said}</span>${here ? `<span class="known" data-known="v${v}"></span>` : ''}</button>`
  }
  const chapters = m.chapterList.length
  return `${all.length ? `<section class="section"><div class="section-head"><h2>Volumes</h2><span class="muted">${read ? `${read}${m.chapters ? ` of ${m.chapters}` : ''} chapters read` : ''}</span>${showWordsButton}</div><div class="vols">${all.map(tile).join('')}</div></section>` : ''}
    <div id="volume-chapters">${at == null || (!chapters && m.splitting) ? '' : volumeChapters(m, at)}</div>`
}
function volumeChapters(m, v) {
  const read = m.list?.progress || 0
  const next = m.chapterList.find((c) => c.number > read)?.number
  const inside = m.chapterList.filter((c) => c.volume === v)
  return `<section class="section"><div class="section-head"><h2>Volume ${v}</h2></div>${inside.length ? `<div class="chaps">${inside.map((c) => `<button class="chap ${c.number <= read ? 'seen' : ''} ${c.number === next ? 'next' : ''}" data-action="manga-read" data-id="${m.id}" data-lang="ja" data-chapter="${c.number}">Chapter ${c.number}<small>${c.number <= read ? `${icons.check}Read` : c.number === next ? 'Next' : ''}</small></button>`).join('')}</div>`
    : `<div class="buttons"><button class="btn" data-action="raw-read" data-volume="${v}">${icons.manga}Read volume ${v}</button></div>`}</section>`
}
export function pickVolume(v, withWords = true) {
  const m = current.manga
  v = Number(v)
  pickedVolume.set(m.id, v)
  for (const b of document.querySelectorAll('.vol[aria-pressed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.volume) === v))
  const box = document.getElementById('volume-chapters')
  if (box) box.innerHTML = volumeChapters(m, v)
  if (withWords) {
    pickedKind.set(m.id, 'volumes')
    pickedPart.set(m.id, `v${v}`)
    showWords()
  }
}
// The row of covers, drawn again (its arrows come with it), at the volume you're on.
function drawVolumes(m) {
  const box = document.getElementById('chapter-section')
  if (!box) return
  box.innerHTML = volumeSection(m)
  makeCarousels(box)
  paintKnown(m.id)
  toVolume()
}
function toVolume() {
  const on = document.querySelector('.vol[aria-pressed="true"]')
  if (on) on.parentElement.scrollLeft = on.offsetLeft - on.parentElement.clientWidth / 2
}
async function volumeCovers(m) {
  toVolume()
  if (covers.has(m.id)) return
  const found = await api(`/api/manga/${m.id}/covers`).catch(() => null)
  if (!found) return
  covers.set(m.id, found)
  if (current.manga?.id === m.id && Object.keys(found).length) drawVolumes(current.manga)
}

// How many words you know in one volume or chapter (renderer/mangawords.js): the one you picked, else your goal, else the first
// volume with a word list, else the chapter that's lit as next. Volumes with a word list show in either language and are
// counted straight away; the others have to be read first, from the Japanese chapters. Not on a phone: Anki Card Miner is on the PC.
let pageWords = null
const leaveWords = () => { pageWords?.stop(); pageWords = null }
window.addEventListener('hashchange', leaveWords)
const pickedPart = new Map() // manga id -> 12, or 'v3'
export function pickWords(value) {
  pickedPart.set(current.manga.id, value.startsWith('v') ? value : Number(value))
  if (value.startsWith('v') && shelfOf(current.manga).includes(Number(value.slice(1)))) pickVolume(value.slice(1), false)
  showWords(null, true)
}
const pickedKind = new Map() // manga id -> 'volumes' or 'chapters': one kind is listed at a time
export function pickKind(kind) {
  pickedKind.set(current.manga.id, kind)
  showWords()
}
const wordLists = new Map() // manga id -> { off, parts }
async function showWords(event, now = false) {
  const id = current.manga?.id
  if (!id || isPhone) return
  if (!wordLists.get(id)?.parts.length) wordLists.set(id, await api(`/api/manga/${id}/wordlists`).catch(() => ({ off: false, parts: [], chapters: [] })))
  const goal = await partFor(id)
  const m = current.manga
  const box = document.getElementById('episode-words')
  const select = document.getElementById('words-part')
  if (m?.id !== id || !box || !select) return
  const { off, parts: listed, chapters: japanese } = wordLists.get(id)
  const readable = m.lang === 'ja' && m.chapterList.length ? m.chapterList : japanese
  const next = readable.find((c) => c.number > (m.list?.progress || 0)) || readable[0]
  const parts = [...new Set([...listed, ...readable.filter((c) => c.volume > 0).map((c) => `v${c.volume}`), ...readable.map((c) => String(c.number))])]
  const numberOf = (part) => Number(part.replace('v', ''))
  const named = (volumes) => parts.filter((p) => p.startsWith('v') === volumes).sort((a, b) => numberOf(a) - numberOf(b))
  const volumes = named(true)
  const firstListed = [`v${next?.volume}`, ...volumes, ...named(false)].find((p) => listed.includes(p))
  const usual = [pickedPart.get(id), goal, `v${volumeAt(m)}`, firstListed, next?.number].find((p) => p != null && parts.includes(String(p)))
  const kind = !volumes.length ? 'chapters' : !named(false).length ? 'volumes' : pickedKind.get(id) || (String(usual).startsWith('v') ? 'volumes' : 'chapters')
  const partOf = (which) => {
    const list = named(which === 'volumes')
    return [usual, goal, ...(which === 'volumes' ? [`v${volumeAt(m)}`, firstListed] : [next?.number]), list[0]].find((p) => p != null && list.includes(String(p)))
  }
  const part = partOf(kind)
  // Nothing to count here (its English chapters): no pane.
  box.closest('.t-body').classList.toggle('no-words', off || part == null)
  // The one that's shown is a list to pick from; the other kind is a button beside it.
  const text = (p) => (String(p).startsWith('v') ? `Volume ${numberOf(String(p))}` : chapterText(Number(p)))
  for (const b of document.querySelectorAll('#words-kind button')) {
    const other = b.dataset.kind === kind ? null : partOf(b.dataset.kind)
    b.hidden = other == null
    if (other != null) b.textContent = text(other)
  }
  select.style.order = kind === 'volumes' ? -1 : 1
  grammar.show(off || part == null ? null : document.getElementById('episode-grammar'), id, String(part).startsWith('v') ? part : Number(part), m.originalName || m.name)
  if (pageWords && pageWords.box === box && pageWords.key === `${id}:${part}`) return
  leaveWords()
  box.hidden = true
  box.innerHTML = ''
  if (off || part == null) return
  picker(select, id, [{ parts: named(kind === 'volumes').map((p) => ({ part: p, text: text(p) })) }], part)
  pageWords = { box, ...chapterWords(box, { id, chapter: String(part).startsWith('v') ? part : Number(part), title: m.originalName || m.name, big: true, onCount: (count) => setKnown(id, String(part), count), now: now || listed.includes(String(part)) }) }
}

// Chapters as a grid of small tiles (not one long list): read ones dimmed, the next one lit, a green dot when it's on
// your PC. Long manga come in tabs of 100, in either language.
const RANGE = 100
const pickedRange = new Map() // manga id + language -> which tab of 100 is open

function chapterTile(m, c, read, nextNumber) {
  const seen = c.number <= read
  const local = m.downloaded.includes(c.number) && !m.volumesMode
  const name = c.title && !/^chapter\s*[\d.]+$/i.test(c.title.trim()) ? c.title : `Chapter ${c.number}`
  return `<button class="ch-tile ${seen ? 'seen' : ''} ${c.number === nextNumber ? 'next' : ''}" data-action="manga-read" data-id="${m.id}" data-lang="${m.lang}" data-chapter="${c.number}"
    title="${esc(name)}${seen ? ' · Read' : ''}${local ? ' · On your PC' : ''}" aria-label="${esc(name)}${seen ? ', read' : ''}">
    <b>${c.number}</b>${local ? '<i class="on-pc" aria-hidden="true"></i>' : ''}</button>`
}

function chapterSection(m, chapters, read) {
  // The next chapter to read is lit; nothing is lit once you've read them all.
  const next = chapters.find((c) => c.number > read)?.number
  const head = `<div class="section-head"><h2>Chapters</h2><span class="muted">${read ? `${read} of ${m.chapters || chapters.length} read` : chapters.length}</span>${showWordsButton}</div>`
  // Tabs of 100 for long manga, opening on the one with your next chapter.
  let shown = chapters
  let tabs = ''
  if (chapters.length > RANGE) {
    // By chapter number (1–100, 101–200…), so half-chapters like 83.5 don't shift the tabs.
    const bucket = (n) => Math.max(0, Math.floor((Math.ceil(n) - 1) / RANGE))
    const buckets = [...new Set(chapters.map((c) => bucket(c.number)))].sort((a, b) => a - b)
    const key = `${m.id}:${m.lang}`
    const at = pickedRange.has(key) && buckets.includes(pickedRange.get(key)) ? pickedRange.get(key) : bucket(next ?? chapters[chapters.length - 1].number)
    shown = chapters.filter((c) => bucket(c.number) === at)
    tabs = `<div class="seasons chapter-ranges" role="tablist">${buckets.map((i) => {
      const part = chapters.filter((c) => bucket(c.number) === i)
      const last = Math.floor(part[part.length - 1].number)
      return `<button role="tab" aria-selected="${i === at}" class="${i === at ? 'on' : ''}" data-action="chapter-range" data-range="${i}">${i * RANGE + 1}–${Math.min(last, (i + 1) * RANGE)}</button>`
    }).join('')}</div>`
  }
  return `<section class="section">${head}${tabs}<div class="chapter-grid">${shown.map((c) => chapterTile(m, c, read, next)).join('')}</div></section>`
}

export function showRange(i) {
  const m = current.manga
  pickedRange.set(`${m.id}:${m.lang}`, Number(i))
  const box = document.getElementById('chapter-section')
  if (box) box.innerHTML = chapterSection(m, m.chapterList, m.list?.progress || 0)
}

// ----- Splitting volumes into chapters: the progress card -----

function splitCard(m) {
  return `<div class="split-card" id="split-card">
    <div class="art" ${bg(m.poster)}></div>
    <div class="info">
      <b>Splitting your volumes into chapters</b>
      <span class="split-what">Getting started…</span>
      <div class="meter"><i style="width:0%"></i></div>
    </div>
    <span class="split-pct">0%</span>
  </div>`
}

function splitText(s) {
  if (s.unpacking) return { what: 'Taking the volume out of your download', pct: 0 }
  if (!s.total) return { what: 'Getting started…', pct: 0 }
  const part = s.steps ? s.step / s.steps : 0
  const within = s.phase === 'chapters' ? 0.3 + 0.7 * part : 0.3 * part
  const pct = Math.min(99, Math.round(((s.done + within) / s.total) * 100))
  const which = `Volume ${s.volume}${s.total > 1 ? ` · ${s.done + 1} of ${s.total}` : ''}`
  const doing = s.phase === 'chapters' ? (s.chapter != null ? `finding where chapter ${s.chapter} starts` : 'finding the chapters') : 'reading its pages'
  return { what: `${which} · ${doing}`, pct }
}

// Asks how splitting is going every second or so, moves the bar, and adds chapters to the list as volumes finish.
async function watchSplit(m) {
  let shown = m.chapterList.length
  for (;;) {
    await new Promise((r) => setTimeout(r, 1200))
    const card = document.getElementById('split-card')
    if (!card || current.manga?.id !== m.id) return // left the page
    const s = await api(`/api/raws/${m.id}/split`).catch(() => null)
    if (!s) continue
    const { what, pct } = splitText(s)
    card.querySelector('.split-what').textContent = what
    card.querySelector('.meter i').style.width = `${s.busy || s.unpacking ? pct : 100}%`
    card.querySelector('.split-pct').textContent = `${s.busy || s.unpacking ? pct : 100}%`
    const finished = !s.busy && !s.unpacking
    if (s.chapters !== shown || finished) {
      shown = s.chapters
      // Just the volumes, their chapters and the buttons are redrawn, in place.
      const fresh = await api(`/api/manga/${m.id}?lang=ja`).catch(() => null)
      const box = document.getElementById('chapter-section')
      if (fresh && box && current.manga?.id === m.id) {
        Object.assign(current.manga, { chapterList: fresh.chapterList, downloaded: fresh.downloaded, source: fresh.source, volumeList: fresh.volumeList, nextVolume: fresh.nextVolume, splitting: fresh.splitting })
        drawVolumes(current.manga)
        document.getElementById('title-acts').innerHTML = mangaActions(current.manga)
        box.parentElement.querySelector(':scope > p.empty')?.remove()
        showWords()
      }
    }
    if (finished) {
      card.classList.add('done')
      card.querySelector('b').textContent = 'Your volumes are split into chapters'
      card.querySelector('.split-what').textContent = `${s.chapters} chapter${s.chapters === 1 ? '' : 's'} ready to read`
      setTimeout(() => { card.classList.add('gone'); setTimeout(() => card.remove(), 400) }, 2500)
      return
    }
  }
}

function relatedHtml(m) {
  if (!m.related.length) return ''
  return `<section class="section"><div class="section-head"><h2>Related</h2></div><div class="posters">${m.related.map((r) => (r.type === 'anime'
    ? `<a class="poster" href="#/anime/${r.id}"><div class="art" ${bg(r.poster)}><span class="tag">Anime</span></div><span class="title" title="${esc(r.name)}">${esc(r.name)}</span></a>`
    : mangaCard(r, { sub: r.relation.replace(/_/g, ' ').toLowerCase().replace(/^./, (x) => x.toUpperCase()) }))).join('')}</div></section>`
}

// ----- Japanese (raws): volumes from Nyaa -----

const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`)

async function showVolumes(m) {
  const shelf = await api(`/api/raws/${m.id}/shelf`).catch(() => null)
  const box = current.manga?.id === m.id ? document.getElementById('raws') : null
  if (!box || !shelf?.downloaded?.length) return
  box.innerHTML = `<section class="section"><div class="section-head"><h2>Volumes on your PC <span class="count">${shelf.downloaded.length}</span></h2></div>
    <div class="volumes">${shelf.downloaded.map((n) => `<button class="volume-tile" data-action="raw-read" data-volume="${n}" ${bg(m.poster)}><b>第${n}巻</b><span>Volume ${n}</span></button>`).join('')}</div></section>`
}

// Download for Japanese volumes: the packs on Nyaa, in the same side panel as chapter downloads.
function volumesPanel(m) {
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Download">
      <div class="drawer-head" ${bg(m.background || m.poster)}>
        <div class="art" ${bg(m.poster)}></div>
        <div><b>${esc(m.name)}</b><span>Japanese volumes · split into chapters once downloaded</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-list"><div id="raws"><div class="skeleton" style="height:120px;border-radius:12px"></div></div></div>
    </aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
  fillJapanese(m)
}

async function fillJapanese(m) {
  const box = () => (current.manga?.id === m.id ? document.querySelector('#drawer-root #raws') || document.getElementById('raws') : null)
  const [shelf, { packs }] = await Promise.all([api(`/api/raws/${m.id}/shelf`), api(`/api/raws/${m.id}/packs`)]).catch((e) => [null, { packs: [], error: e.message }])
  if (!box()) return
  current.raws = { shelf: shelf?.downloaded || [], packs, contents: null, pack: null }
  let html = `<section class="section"><div class="section-head"><h2>Your Japanese volumes <span class="count">${current.raws.shelf.length}</span></h2></div>`
  if (shelf?.splitting) html += '<p class="muted">Splitting your download into volumes…</p>'
  html += current.raws.shelf.length
    ? `<div class="volumes">${current.raws.shelf.map((n) => `<button class="volume-tile" data-action="raw-read" data-volume="${n}" ${bg(m.poster)}><b>第${n}巻</b><span>Volume ${n}</span></button>`).join('')}</div>`
    : '<p class="empty">None on your PC yet. Download them from a pack below.</p>'
  html += '</section>'
  html += `<section class="section"><div class="section-head"><h2>Get volumes</h2><span class="muted">from Nyaa (Literature – Raw)</span></div>`
  if (!packs.length) html += '<p class="empty">No Japanese packs found for this manga.</p>'
  else {
    html += `<label class="list-status pack-pick"><span>Pack</span><select data-change="raw-pack" aria-label="Pack">
      ${packs.map((p, i) => `<option value="${i}">${esc(p.title.slice(0, 80))} · ${p.seeders} seeders · ${esc(p.size)}</option>`).join('')}</select></label>
      <div id="raw-contents"><p class="muted">Looking inside the pack…</p></div>`
  }
  html += '</section>'
  box().innerHTML = html
  if (packs.length) showPack(0)
}

export async function showPack(i) {
  const m = current.manga
  const pack = current.raws.packs[i]
  current.raws.pack = pack
  const box = document.getElementById('raw-contents')
  if (!box) return
  box.innerHTML = '<p class="muted">Looking inside the pack… (this can take up to a minute)</p>'
  let c
  try {
    c = await api(`/api/raws/volumes?hash=${pack.infoHash}&title=${encodeURIComponent(pack.title)}`)
  } catch (error) {
    if (current.raws.pack === pack) box.innerHTML = `<p class="empty">${esc(error.message)} Try another pack.</p>`
    return
  }
  if (current.raws.pack !== pack || !document.getElementById('raw-contents')) return
  current.raws.contents = c
  const have = new Set(current.raws.shelf)
  if (c.bundle) {
    box.innerHTML = `<div class="setting"><div class="label"><b>${c.bundle.range ? `Volumes ${c.bundle.range[0]}–${c.bundle.range[1]}` : 'Every volume'} in one download (${gb(c.bundle.size)})</b>
        <span>Kotatsu splits it into volumes once it's downloaded.</span></div>
      <button class="btn small primary" data-action="raw-download-bundle">${icons.download}Download</button></div>`
  } else if (c.volumes.length) {
    const missing = c.volumes.filter((v) => !have.has(v.volume))
    box.innerHTML = `${missing.length > 1 ? `<div class="buttons" style="margin-bottom:10px"><button class="btn small primary" data-action="raw-download-all">${icons.download}All ${missing.length} volumes</button></div>` : ''}
      <div class="chapter-list">${c.volumes.map((v) => `<div class="chapter"><div class="go" style="cursor:default"><b lang="ja">第${v.volume}巻</b><span>Volume ${v.volume} · ${gb(v.size)}</span></div>
        ${have.has(v.volume) ? '<span class="dl" title="On your PC">✓</span>' : `<button class="dl" data-action="raw-download" data-volume="${v.volume}" aria-label="Download volume ${v.volume}">${icons.download}</button>`}</div>`).join('')}</div>`
  } else {
    box.innerHTML = '<p class="empty">Kotatsu can\'t tell which volumes are in this pack. Try another pack.</p>'
  }
}

export async function downloadRaw(which) {
  const m = current.manga
  const { pack, contents } = current.raws
  let body
  if (which === 'bundle') body = { infoHash: pack.infoHash, bundle: contents.bundle }
  else {
    const have = new Set(current.raws.shelf)
    const vols = which === 'all' ? contents.volumes.filter((v) => !have.has(v.volume)) : contents.volumes.filter((v) => v.volume === Number(which))
    body = { infoHash: pack.infoHash, volumes: vols.map((v) => ({ volume: v.volume, idx: v.idx })) }
  }
  const { queued } = await api(`/api/raws/${m.id}/download`, body)
  toast(which === 'bundle' ? `Downloading ${m.name} (Japanese). It'll appear here once it's split into volumes.`
    : `Downloading ${queued.length} Japanese volume${queued.length === 1 ? '' : 's'} of ${m.name}`, 'good')
}

function chapterRow(m, c, read) {
  const local = m.downloaded.includes(c.number)
  const seen = c.number <= read
  // From your volumes, every chapter is on your PC anyway; the volume it's in is more use to see.
  const fromVolume = m.volumesMode
  const sub = fromVolume && c.volume ? `Volume ${c.volume}` : c.title.replace(/^chapter\s*[\d.]+\s*[:\-–]?\s*/i, '')
  return `<div class="chapter ${seen ? 'seen' : ''}">
    <button class="go" data-action="manga-read" data-id="${m.id}" data-lang="${m.lang}" data-chapter="${c.number}">
      <b>${chapterText(c.number)}</b><span>${esc(sub)}</span>
      ${seen ? '<i class="read">Read</i>' : ''}${local && !fromVolume ? '<i class="saved">On your PC</i>' : ''}
    </button>
    ${fromVolume ? '' : local ? '<span class="dl" title="On your PC">✓</span>' : `<button class="dl" data-action="manga-download" data-chapter="${c.number}" aria-label="Download chapter ${c.number}" title="Download chapter ${c.number}">${icons.download}</button>`}
  </div>`
}

export async function setStatus(status) {
  const m = current.manga
  if (!status) return toast('To take it off your list, use AniList itself.', 'bad')
  await api(`/api/anime/${m.id}/list`, { status, progress: m.list?.progress || 0 })
  toast(`Saved to your AniList: ${LISTS.find(([s]) => s === status)[1]}`, 'good')
}

// ----- Downloading -----

// The next volume of an all-in-one download: the page shows its card right away, and the chapters as they're found.
export async function addNextVolume() {
  await api(`/api/raws/${current.manga.id}/next`, {})
  window.dispatchEvent(new Event('hashchange'))
}

export async function downloadChapters(numbers) {
  const m = current.manga
  const { queued } = await api(`/api/manga/${m.id}/download`, { chapters: numbers, lang: m.lang })
  toast(queued.length ? `Downloading ${queued.length} chapter${queued.length === 1 ? '' : 's'} of ${m.name}` : 'Those chapters are already on your PC.', 'good')
}

export function downloadPanel() {
  const m = current.manga
  closeDrawer()
  if (m.volumesMode) return volumesPanel(m)
  const missing = m.chapterList.filter((c) => !m.downloaded.includes(c.number))
  const unread = missing.filter((c) => c.number > (m.list?.progress || 0))
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Download">
      <div class="drawer-head" ${bg(m.background || m.poster)}>
        <div class="art" ${bg(m.poster)}></div>
        <div><b>${esc(m.name)}</b><span>${missing.length ? `${missing.length} of ${m.chapterList.length} chapters not on your PC` : 'Every chapter is on your PC'}</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-list">
        <div class="buttons" style="padding:4px 4px 10px">
          ${missing.length ? `<button class="btn small primary" data-action="manga-download-all">${icons.download}All ${missing.length} chapters</button>` : ''}
          ${unread.length && unread.length !== missing.length ? `<button class="btn small" data-action="manga-download-unread">${icons.download}The ${unread.length} you haven't read</button>` : ''}
        </div>
        <div class="label">One chapter</div>
        ${[...m.chapterList].reverse().map((c) => `<div class="stream"><div class="go" style="cursor:default"><div class="q"><b>${c.number}</b></div>
            <div class="what"><span class="rel">${esc(c.title)}</span></div></div>
            ${m.downloaded.includes(c.number) ? '<span class="dl" style="color:#7EE2A0" title="On your PC">✓</span>'
              : `<button class="dl" data-action="manga-download" data-chapter="${c.number}" aria-label="Download chapter ${c.number}">${icons.download}</button>`}</div>`).join('')}
      </div>
    </aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
}

export const missingChapters = (onlyUnread) => current.manga.chapterList
  .filter((c) => !current.manga.downloaded.includes(c.number) && (!onlyUnread || c.number > (current.manga.list?.progress || 0)))
  .map((c) => c.number)

// ----- The reader -----
// Modes: pages right to left (Japanese manga), pages left to right, or one long strip (webtoons).

const MODES = [['rtl', 'Pages, right to left'], ['double', 'Two pages, right to left'], ['ltr', 'Pages, left to right'], ['strip', 'Long strip']]
// How big a page is drawn, before zoom. In the long strip "Fit screen" is a comfortable reading width.
const FITS = [['screen', 'Fit screen'], ['width', 'Fit width'], ['height', 'Fit height'], ['original', 'Original size']]
const ZOOM_MIN = 0.5
const ZOOM_MAX = 4
const STRIP_WIDTH = 860

export async function openReader(id, chapter, startPage = 1, kind = 'en') {
  const japanese = kind === true // whole Japanese volumes from Nyaa
  const ja = kind === 'ja' // Japanese chapters
  const lang = ja ? 'ja' : 'en'
  if (!current.manga || current.manga.id !== Number(id) || (current.manga.lang || 'en') !== lang) current.manga = await api(`/api/manga/${id}?lang=${lang}`)
  // Japanese volumes: "chapters" are the volumes on your PC, and progress stays in Kotatsu (AniList counts chapters).
  const shelf = japanese ? (await api(`/api/raws/${id}/shelf`)).downloaded.map((n) => ({ number: n })) : null
  const label = (n) => (japanese ? `第${n}巻 · Volume ${n}` : chapterText(n))
  const m = current.manga
  const chapters = shelf || m.chapterList
  let at = chapters.findIndex((c) => c.number === Number(chapter))
  if (at < 0 && m.downloaded.includes(Number(chapter))) at = -1
  const root = document.getElementById('player-root')
  const defaultMode = m.country === 'KR' || m.country === 'CN' ? 'strip' : 'rtl'
  const state = { mode: localStorage.getItem(`readMode:${m.id}`) || defaultMode, pages: [], page: Math.max(1, Number(startPage) || 1), chapter: Number(chapter), closed: false }
  // Fit and zoom are kept per series, like the reading mode.
  state.fit = FITS.some(([k]) => k === localStorage.getItem(`readFit:${m.id}`)) ? localStorage.getItem(`readFit:${m.id}`) : 'screen'
  state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(localStorage.getItem(`readZoom:${m.id}`)) || 1))

  root.innerHTML = `<div class="reader" tabindex="-1">
    <div class="reader-top">
      <button class="pbtn" data-r="close" aria-label="Back">${icons.back}</button>
      <div class="names"><b>${esc(m.name)}</b><span class="chapter-name"></span></div>
      <div class="grow"></div>
      ${japanese || ja ? `<button class="pbtn bubble-btn" data-r="bubble" title="Drag a box around a speech bubble to save it to Anki Card Miner">${icons.save}Save bubble</button>` : ''}
      ${ja ? `<button class="pbtn bubble-btn" data-r="words" aria-pressed="false" hidden>${icons.words}Words</button>` : ''}
      <select class="mode" aria-label="Reading mode">${MODES.map(([k, label]) => `<option value="${k}" ${k === state.mode ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <select class="fit" aria-label="Page size">${FITS.map(([k, label]) => `<option value="${k}" ${k === state.fit ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <div class="zoom" role="group" aria-label="Zoom">
        <button data-r="zoom-out" aria-label="Zoom out" title="Zoom out (−)">−</button>
        <button class="zoom-label" data-r="zoom-reset" title="Back to 100% (0)"></button>
        <button data-r="zoom-in" aria-label="Zoom in" title="Zoom in (+, or Ctrl and the mouse wheel)">+</button>
      </div>
      <button class="pbtn" data-r="fullscreen" aria-label="Full screen">${icons.fullscreen}</button>
    </div>
    <div class="reader-body"><div class="status"><div class="spinner"></div><span>Loading…</span></div></div>
    <div class="reader-bottom">
      <button class="pbtn" data-r="prev-chapter">‹ Previous ${japanese ? 'volume' : 'chapter'}</button>
      <input type="range" class="page-slider" min="1" max="1" value="1" aria-label="Go to page">
      <span class="page-count"></span>
      <button class="pbtn" data-r="next-chapter">Next ${japanese ? 'volume' : 'chapter'} ›</button>
    </div>
    ${ja ? `<aside class="words-panel" aria-label="Words"><div class="words-hide"><button class="pbtn" data-r="words" aria-label="Hide words">${icons.back}</button></div><div class="words-box" hidden></div></aside>` : ''}
  </div>`
  const el = root.querySelector('.reader')
  const body = el.querySelector('.reader-body')
  el.focus()
  // A page picture that didn't come: asked for once more a few seconds later (the site may just have been busy).
  body.addEventListener('error', (e) => {
    const img = e.target
    if (img.tagName !== 'IMG' || img.dataset.retried || !img.src.includes('/api/manga/image')) return
    img.dataset.retried = '1'
    setTimeout(() => { if (!state.closed) img.src = `${img.src}&again=1` }, 3000)
  }, true)

  const number = () => state.chapter
  const neighbour = (step) => {
    const i = chapters.findIndex((c) => c.number === number())
    return chapters[i + step]?.number
  }

  // The words of the chapter being read, beside its pages. Closed until you press Words, and then as you last left it, the
  // same choice as in the player.
  let words = null
  function startWords() {
    words?.stop()
    if (!ja || isPhone) return
    words = chapterWords(el.querySelector('.words-panel .words-box'), {
      id: m.id, chapter: number(), title: m.originalName || m.name,
      onChange: () => {
        if (state.closed) return
        el.querySelector('.reader-top [data-r="words"]').hidden = false
        openWords(isOpen('player'))
      },
    })
  }
  function openWords(on) {
    if (el.classList.contains('words-open') === on) return
    // The long strip's pages can change size with the room there is: the one you're on stays where it is.
    const strip = body.querySelector('.strip')
    const img = strip?.querySelector(`img[data-n="${state.page}"]`)
    const down = img && (strip.scrollTop - img.offsetTop) / Math.max(1, img.offsetHeight)
    el.classList.toggle('words-open', on)
    el.querySelector('.reader-top [data-r="words"]').setAttribute('aria-pressed', String(on))
    layout()
    if (img) strip.scrollTop = img.offsetTop + down * img.offsetHeight
  }

  async function load(n, page = 1) {
    state.chapter = n
    state.page = page
    startWords()
    el.querySelector('.chapter-name').textContent = label(n)
    el.querySelector('[data-r="prev-chapter"]').disabled = neighbour(-1) === undefined
    el.querySelector('[data-r="next-chapter"]').disabled = neighbour(1) === undefined
    body.innerHTML = '<div class="status"><div class="spinner"></div><span>Loading…</span></div>'
    try {
      state.pages = (await api(japanese ? `/api/raws/${m.id}/pages?volume=${n}` : `/api/manga/${m.id}/pages?chapter=${n}&lang=${lang}`)).pages
    } catch (error) {
      body.innerHTML = `<div class="status"><span>Couldn't load this chapter: ${esc(error.message)}</span></div>`
      return
    }
    state.page = Math.min(state.page, state.pages.length)
    draw()
  }

  // Two pages side by side, read right to left like the book. The cover is on its own, and so is a wide page
  // (a double-page picture) so it isn't squashed next to another.
  const wide = new Map()
  const isWide = (n) => {
    if (!wide.has(n)) {
      wide.set(n, new Promise((resolve) => {
        const img = new Image()
        img.onload = () => resolve(img.naturalWidth > img.naturalHeight * 1.05)
        img.onerror = () => resolve(false)
        img.src = state.pages[n - 1]
      }))
    }
    return wide.get(n)
  }
  let drawing = 0
  async function drawDouble() {
    const mine = ++drawing
    const a = state.page
    let pair = a > 1 && a < state.pages.length
    if (pair) {
      const [wa, wb] = await Promise.all([isWide(a), isWide(a + 1)])
      if (wa || wb) pair = false
    }
    if (mine !== drawing || state.closed) return
    state.shown = pair ? 2 : 1
    const img = (n) => `<img alt="Page ${n}" data-n="${n}" src="${esc(state.pages[n - 1] || '')}">`
    body.innerHTML = `<div class="spread double"><div class="pages">${pair ? img(a + 1) : ''}${img(a)}</div></div>
      <button class="zone left" data-r="next" aria-label="Next pages"></button>
      <button class="zone right" data-r="prev" aria-label="Previous pages"></button>`
    for (const n of [a + 2, a + 3]) if (state.pages[n - 1]) { new Image().src = state.pages[n - 1]; isWide(n) }
    layout()
    count()
  }

  function draw() {
    el.dataset.mode = state.mode
    if (state.mode === 'double') return drawDouble()
    state.shown = 1
    if (state.mode === 'strip') {
      body.innerHTML = `<div class="strip">${state.pages.map((src, i) => `<img src="${esc(src)}" alt="Page ${i + 1}" loading="${i < 4 ? 'eager' : 'lazy'}" data-n="${i + 1}">`).join('')}
        <div class="strip-end">${neighbour(1) !== undefined ? `<button class="btn primary" data-r="next-chapter">Next: ${label(neighbour(1))}</button>` : '<span class="muted">That\'s the last chapter.</span>'}</div></div>`
      const strip = body.querySelector('.strip')
      for (const img of strip.querySelectorAll('img')) img.addEventListener('load', () => { img.classList.add('loaded'); sizeStripPage(img) }, { once: true })
      layout()
      if (state.page > 1) requestAnimationFrame(() => strip.querySelector(`img[data-n="${state.page}"]`)?.scrollIntoView())
      let lastTop = 0
      strip.addEventListener('scroll', () => {
        const imgs = [...strip.querySelectorAll('img')]
        const seen = imgs.filter((img) => img.getBoundingClientRect().top < window.innerHeight / 2).pop()
        if (seen) setPage(Number(seen.dataset.n))
        // The bars slide away while you read down, and come back when you scroll up (or reach the end).
        const down = strip.scrollTop > lastTop + 4
        const up = strip.scrollTop < lastTop - 4
        const atEnd = strip.scrollTop + strip.clientHeight >= strip.scrollHeight - 40
        if (down && strip.scrollTop > 80 && !atEnd) el.classList.add('bars-hidden')
        else if (up || atEnd || strip.scrollTop < 80) el.classList.remove('bars-hidden')
        if (down || up) lastTop = strip.scrollTop
      }, { passive: true })
    } else {
      body.innerHTML = `<div class="spread"><div class="pages"><img alt="Page ${state.page}" data-n="${state.page}" src="${esc(state.pages[state.page - 1] || '')}"></div></div>
        <button class="zone left" data-r="${state.mode === 'rtl' ? 'next' : 'prev'}" aria-label="${state.mode === 'rtl' ? 'Next page' : 'Previous page'}"></button>
        <button class="zone right" data-r="${state.mode === 'rtl' ? 'prev' : 'next'}" aria-label="${state.mode === 'rtl' ? 'Previous page' : 'Next page'}"></button>`
      // The next two pages load in the background, so turning is instant.
      for (const n of [state.page, state.page + 1]) if (state.pages[n]) new Image().src = state.pages[n]
      layout()
    }
    if (state.mode !== 'strip') el.classList.remove('bars-hidden')
    count()
  }

  // ----- Page size: fit (screen, width, height, original) times zoom -----
  // One page in the long strip: its width. Before its picture has loaded only the reading width is known.
  function sizeStripPage(img, box = body.querySelector('.strip')) {
    if (!box) return
    const cw = box.clientWidth
    const nw = img.naturalWidth
    const nh = img.naturalHeight
    let w = Math.min(cw, STRIP_WIDTH)
    if (state.fit === 'width') w = cw
    else if (state.fit === 'original' && nw) w = nw
    else if (state.fit === 'height' && nw && nh) w = (box.clientHeight - 58) * nw / nh
    img.style.width = `${Math.round(w * state.zoom)}px`
  }
  // The page (or two) on screen: all of their height is worked out together, so two pages stay the same height.
  function layout() {
    const strip = body.querySelector('.strip')
    if (strip) {
      for (const img of strip.querySelectorAll('img')) sizeStripPage(img, strip)
      return
    }
    const box = body.querySelector('.spread')
    if (!box) return
    const imgs = [...box.querySelectorAll('img')]
    const waiting = imgs.filter((img) => !img.naturalWidth)
    if (waiting.length) {
      for (const img of waiting) img.addEventListener('load', layout, { once: true })
      return
    }
    const cw = box.clientWidth - 12
    const ch = box.clientHeight - 12
    const ratio = imgs.reduce((sum, img) => sum + img.naturalWidth / img.naturalHeight, 0) // total width at height 1
    let h = Math.min(ch, cw / ratio)
    if (state.fit === 'width') h = cw / ratio
    else if (state.fit === 'height') h = ch
    else if (state.fit === 'original') h = Math.max(...imgs.map((img) => img.naturalHeight))
    h = Math.round(h * state.zoom)
    for (const img of imgs) { img.style.height = `${h}px`; img.style.width = 'auto' }
    box.classList.toggle('zoomed', box.scrollWidth > box.clientWidth + 2 || box.scrollHeight > box.clientHeight + 2)
  }
  function showZoom() {
    el.querySelector('.zoom-label').textContent = `${Math.round(state.zoom * 100)}%`
  }
  // Zooming keeps the part you're looking at in place: in the strip the page you're on, in the page views the middle.
  function setZoom(z) {
    z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100))
    if (z === state.zoom) return
    const strip = body.querySelector('.strip')
    const box = strip || body.querySelector('.spread')
    let anchor = null
    if (strip) {
      const img = strip.querySelector(`img[data-n="${state.page}"]`)
      if (img) anchor = { img, frac: (strip.scrollTop - img.offsetTop) / Math.max(1, img.offsetHeight) }
    } else if (box) anchor = { x: (box.scrollLeft + box.clientWidth / 2) / Math.max(1, box.scrollWidth), y: (box.scrollTop + box.clientHeight / 2) / Math.max(1, box.scrollHeight) }
    state.zoom = z
    localStorage.setItem(`readZoom:${m.id}`, String(z))
    layout()
    showZoom()
    if (strip && anchor?.img) strip.scrollTop = anchor.img.offsetTop + anchor.frac * anchor.img.offsetHeight
    else if (box && anchor) {
      box.scrollLeft = anchor.x * box.scrollWidth - box.clientWidth / 2
      box.scrollTop = anchor.y * box.scrollHeight - box.clientHeight / 2
    }
  }
  showZoom()
  window.addEventListener('resize', layout)
  body.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return
    e.preventDefault()
    setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))
  }, { passive: false })
  // Zoomed in on a page: drag it to look around (a drag doesn't turn the page; a click still does).
  let pan = null
  let panned = false
  body.addEventListener('pointerdown', (e) => {
    const box = body.querySelector('.spread.zoomed')
    if (!box || e.button !== 0 || e.target.closest('.bubble-layer')) return
    pan = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop, box }
    panned = false
  })
  window.addEventListener('pointermove', (e) => {
    if (!pan) return
    const dx = e.clientX - pan.x
    const dy = e.clientY - pan.y
    if (!panned && Math.hypot(dx, dy) < 5) return
    panned = true
    el.classList.add('panning')
    pan.box.scrollLeft = pan.left - dx
    pan.box.scrollTop = pan.top - dy
  })
  window.addEventListener('pointerup', () => { pan = null; el.classList.remove('panning') })
  el.addEventListener('click', (e) => { if (panned) { panned = false; e.stopPropagation(); e.preventDefault() } }, true)
  // The long strip: wherever you were, the bars come back when the mouse goes near them.
  el.addEventListener('mousemove', (e) => { if (e.clientY < 70 || e.clientY > window.innerHeight - 60) el.classList.remove('bars-hidden') })

  function count() {
    el.querySelector('.page-count').textContent = !state.pages.length ? ''
      : state.shown === 2 ? `Pages ${state.page}–${state.page + 1} of ${state.pages.length}` : `Page ${state.page} of ${state.pages.length}`
    const slider = el.querySelector('.page-slider')
    slider.max = String(Math.max(1, state.pages.length))
    slider.value = String(state.page)
    slider.hidden = state.pages.length < 2
    // Right-to-left reading: the slider runs that way too.
    slider.style.direction = state.mode === 'rtl' || state.mode === 'double' ? 'rtl' : 'ltr'
  }
  el.querySelector('.page-slider').addEventListener('input', (e) => {
    const n = Number(e.target.value)
    if (state.mode === 'strip') {
      body.querySelector(`.strip img[data-n="${n}"]`)?.scrollIntoView()
      setPage(n)
    } else {
      state.page = n
      draw()
      saveProgress()
    }
  })

  let saveTimer = null
  function setPage(n) {
    if (n === state.page) return
    state.page = n
    count()
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveProgress, 800)
  }

  function turn(step) {
    // Two pages at a time in the two-page view (one back from page 2, so the cover comes back on its own).
    if (state.mode === 'double') step = step > 0 ? state.shown || 1 : -(state.page > 2 ? 2 : 1)
    const n = state.page + step
    if (n < 1) {
      if (neighbour(-1) !== undefined) load(neighbour(-1), 1)
      return
    }
    if (n > state.pages.length) {
      saveProgress(true)
      if (neighbour(1) !== undefined) load(neighbour(1), 1)
      else toast("That's the last chapter.")
      return
    }
    state.page = n
    draw()
    saveProgress()
  }

  async function saveProgress(finishedChapter = false) {
    if (!state.pages.length) return
    const reply = await api('/api/progress', {
      id: `${japanese ? 'mgj' : ja ? 'mgjc' : 'mg'}${m.id}`, type: japanese ? 'manga-raw' : 'manga', anilistId: m.id, name: m.originalName || m.name, english: m.english || '', poster: m.poster, background: m.background || m.poster,
      videoId: `${japanese ? 'mgj' : ja ? 'mgjc' : 'mg'}${m.id}:${state.chapter}`, episode: state.chapter, episodes: m.chapters,
      position: finishedChapter ? state.pages.length : state.page, duration: state.pages.length,
    }).catch(() => null)
    if (reply?.deleted) toast(`Moved ${reply.deleted} to the Recycle Bin`, 'good')
    if (reply?.synced?.status) toast(reply.synced.finished ? `AniList updated: chapter ${reply.synced.progress} read${reply.synced.status === 'COMPLETED' ? ' · Completed' : ''}` : `AniList updated: ${reply.synced.status === 'REPEATING' ? 'Rereading' : 'Reading'}`, 'good')
    else if (reply?.synced?.error) toast(`Couldn't update AniList: ${reply.synced.error}`, 'bad')
  }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-r]')
    if (!b) return
    const r = b.dataset.r
    if (r === 'close') close()
    else if (r === 'next') turn(1)
    else if (r === 'prev') turn(-1)
    else if (r === 'next-chapter' && neighbour(1) !== undefined) {
      saveProgress(true)
      load(neighbour(1), 1)
    } else if (r === 'prev-chapter' && neighbour(-1) !== undefined) load(neighbour(-1), 1)
    else if (r === 'fullscreen') window.kotatsu.toggleFullscreen()
    else if (r === 'bubble') pickBubble()
    else if (r === 'words') {
      const on = !el.classList.contains('words-open')
      setOpen('player', on)
      openWords(on)
    }
    else if (r === 'zoom-in') setZoom(state.zoom * 1.2)
    else if (r === 'zoom-out') setZoom(state.zoom / 1.2)
    else if (r === 'zoom-reset') setZoom(1)
  })

  // ----- Save bubble: drag a box over the page; that part of the picture is read and sent to Anki Card Miner -----
  function pickBubble() {
    if (el.querySelector('.bubble-layer')) return
    const layer = document.createElement('div')
    layer.className = 'bubble-layer'
    layer.innerHTML = '<div class="bubble-hint">Drag a box around a speech bubble · Esc to cancel</div><div class="bubble-box" hidden></div>'
    body.append(layer)
    const box = layer.querySelector('.bubble-box')
    let from = null
    const finish = () => {
      layer.remove()
      document.removeEventListener('keydown', cancel, true)
    }
    const cancel = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish() } }
    document.addEventListener('keydown', cancel, true)
    layer.addEventListener('mousedown', (e) => {
      from = { x: e.clientX, y: e.clientY }
      box.hidden = false
    })
    layer.addEventListener('mousemove', (e) => {
      if (!from) return
      const r = layer.getBoundingClientRect()
      Object.assign(box.style, {
        left: `${Math.min(from.x, e.clientX) - r.left}px`, top: `${Math.min(from.y, e.clientY) - r.top}px`,
        width: `${Math.abs(e.clientX - from.x)}px`, height: `${Math.abs(e.clientY - from.y)}px`,
      })
    })
    layer.addEventListener('mouseup', async (e) => {
      if (!from) return
      const rect = { left: Math.min(from.x, e.clientX), top: Math.min(from.y, e.clientY), right: Math.max(from.x, e.clientX), bottom: Math.max(from.y, e.clientY) }
      from = null
      finish()
      if (rect.right - rect.left < 12 || rect.bottom - rect.top < 12) return
      await saveBubble(rect)
    })
  }

  async function saveBubble(rect) {
    // The page picture under the middle of the box.
    const cx = (rect.left + rect.right) / 2
    const cy = (rect.top + rect.bottom) / 2
    const img = [...body.querySelectorAll('img')].find((i) => {
      const r = i.getBoundingClientRect()
      return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
    })
    if (!img || !img.naturalWidth) return toast('Draw the box on the page.', 'bad')
    const r = img.getBoundingClientRect()
    const sx = img.naturalWidth / r.width
    const sy = img.naturalHeight / r.height
    const x = Math.max(0, (rect.left - r.left) * sx)
    const y = Math.max(0, (rect.top - r.top) * sy)
    const w = Math.min(img.naturalWidth - x, (rect.right - rect.left) * sx)
    const h = Math.min(img.naturalHeight - y, (rect.bottom - rect.top) * sy)
    // Small bubbles are enlarged, since Windows' text reader does better with bigger letters.
    const grow = Math.max(1, Math.min(3, 600 / Math.max(w, h)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(w * grow)
    canvas.height = Math.round(h * grow)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    // Grey and smoothly enlarged reads best (small marks like the dots on が survive).
    ctx.filter = 'grayscale(1)'
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, x, y, w, h, 0, 0, canvas.width, canvas.height)
    let picture
    try {
      picture = canvas.toDataURL('image/png')
    } catch {
      return toast("Couldn't copy this page's picture.", 'bad')
    }
    const page = Number(img.dataset.n) || state.page
    const reply = await api('/api/save-bubble', { picture, title: m.name, chapter: state.chapter, page, mediaId: m.id, poster: m.poster }).catch((error) => ({ error: error.message }))
    toast(reply.error || (reply.toPc ? 'Sent to your PC: it reads the Japanese and passes it to Anki Card Miner' : `Saved: ${reply.sentence}${reply.waiting ? ' · added when Anki Card Miner opens' : ''}`), reply.error ? 'bad' : 'good')
  }
  el.querySelector('.fit').addEventListener('change', (e) => {
    state.fit = e.target.value
    localStorage.setItem(`readFit:${m.id}`, state.fit)
    state.zoom = 1 // a new fit starts at its own size
    localStorage.setItem(`readZoom:${m.id}`, '1')
    showZoom()
    layout()
    el.focus()
  })
  el.querySelector('.mode').addEventListener('change', (e) => {
    state.mode = e.target.value
    localStorage.setItem(`readMode:${m.id}`, state.mode)
    draw()
    el.focus()
  })

  function onKey(e) {
    if (e.target.matches('select')) return
    // In the words panel these press its buttons and scroll its list.
    if (e.target.closest('.words-panel') && [' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return
    const rightToLeft = state.mode === 'rtl' || state.mode === 'double'
    const forward = rightToLeft ? 'ArrowLeft' : 'ArrowRight'
    const back = rightToLeft ? 'ArrowRight' : 'ArrowLeft'
    const strip = body.querySelector('.strip')
    const zoomed = body.querySelector('.spread.zoomed')
    if (e.key === 'Escape') close()
    else if ((e.key === '+' || e.key === '=') && !e.altKey) setZoom(state.zoom * 1.2)
    else if ((e.key === '-' || e.key === '_') && !e.altKey) setZoom(state.zoom / 1.2)
    else if (e.key === '0' && !e.altKey) setZoom(1)
    // The long strip: a screen at a time with Space, Page Down and the arrows (Shift+Space goes back up).
    else if (strip && (e.key === 'ArrowDown' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey))) strip.scrollBy({ top: (e.key === 'ArrowDown' ? 0.35 : 0.85) * strip.clientHeight, behavior: 'smooth' })
    else if (strip && (e.key === 'ArrowUp' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey))) strip.scrollBy({ top: -(e.key === 'ArrowUp' ? 0.35 : 0.85) * strip.clientHeight, behavior: 'smooth' })
    else if (strip && e.key === 'Home') strip.scrollTo({ top: 0 })
    else if (strip && e.key === 'End') strip.scrollTo({ top: strip.scrollHeight })
    // A zoomed page: up and down look around it.
    else if (zoomed && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) zoomed.scrollBy({ top: (e.key === 'ArrowDown' ? 1 : -1) * 0.4 * zoomed.clientHeight, behavior: 'smooth' })
    else if (state.mode !== 'strip' && (e.key === forward || e.key === ' ' || e.key === 'PageDown')) turn(1)
    else if (state.mode !== 'strip' && (e.key === back || e.key === 'PageUp')) turn(-1)
    else if (e.key === 'f') window.kotatsu.toggleFullscreen()
    else return
    e.preventDefault()
  }
  document.addEventListener('keydown', onKey)

  function close() {
    window.kotatsu.leaveFullscreen()
    if (state.closed) return
    state.closed = true
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('resize', layout)
    words?.stop()
    saveProgress()
    root.innerHTML = ''
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }

  await load(Number(chapter), state.page)
}
