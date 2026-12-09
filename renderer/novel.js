// Light novels on the Manga tab: EPUB volumes from Nyaa (server/novels.js), their chapters, and the text reader.
import { api, esc, toast, bg, current, hero, planBig } from './app.js'
import { icons } from './icons.js'
import { closeDrawer } from './motion.js'

const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`)
// Where you are in this novel, from Continue reading: { volume, index, pct } or null.
const placeOf = (p) => {
  const m = /:([\d.]+):(\d+)$/.exec(p?.videoId || '')
  return m ? { volume: Number(m[1]), index: Number(m[2]), pct: p.position || 0, finished: p.finished, next: p.next } : null
}

// ----- The novel's page: what's below the description -----

const FRONT = /^(cover|table of contents|contents|color inserts?|colou?r illustrations?|insert|copyrights?|credits|copyrights? and credits|title page|table of contents page|frontmatter|front matter|newsletter)\b/i

export async function novelSection(m) {
  const p = (await api('/api/progress').catch(() => [])).find((x) => x.id === `mgn${m.id}`)
  let at = placeOf(p)
  // A finished chapter: carry on with the next one.
  if (at?.finished && at.next) at = { ...placeOf({ videoId: at.next.videoId }), pct: 0 }
  // Read starts at the story (the prologue or chapter 1), past the cover, contents and credits pages.
  const first = m.shelf.find((v) => v.chapters.length)
  const story = first ? Math.max(0, first.chapters.findIndex((t) => !FRONT.test(t))) : 0
  const go = at && m.shelf.some((v) => v.volume === at.volume) ? at : first ? { volume: first.volume, index: story, pct: 0 } : null
  const goName = go && m.shelf.find((v) => v.volume === go.volume)?.chapters[go.index]
  let html = `<div class="buttons">
    ${go ? `<button class="btn primary" data-action="novel-read" data-volume="${go.volume}" data-chapter="${go.index}" data-pct="${go.pct}">${icons.manga}${at ? `Continue · Volume ${go.volume}` : 'Read'}</button>` : ''}
    <button class="btn" data-action="novel-get">${icons.download}Get volumes</button>
    ${go && at && goName ? `<span class="list-count">${esc(goName)}${go.pct ? ` · ${go.pct}% read` : ''}</span>` : ''}
  </div>`
  if (!m.shelf.length) {
    html += `<p class="empty">No volumes on your PC yet. Press Get volumes to download this light novel's EPUBs from Nyaa, then read them here.</p>`
    return html
  }
  html += `<section class="section"><div class="section-head"><h2>Volumes on your PC <span class="count">${m.shelf.length}</span></h2><span class="muted">Chapters from each EPUB</span></div>
    <div class="novel-volumes">${m.shelf.map((v) => `<details class="novel-volume" ${go?.volume === v.volume ? 'open' : ''}>
      <summary><span class="novel-cover" ${bg(m.poster)}></span><b>Volume ${v.volume}</b><span class="muted">${v.problem ? esc(v.problem) : `${v.chapters.length} chapter${v.chapters.length === 1 ? '' : 's'}`}</span></summary>
      <div class="chapter-list">${v.chapters.map((title, i) => {
        const here = at && at.volume === v.volume && at.index === i
        const seen = at && (v.volume < at.volume || (v.volume === at.volume && i < at.index))
        return `<div class="chapter ${seen ? 'seen' : ''} ${FRONT.test(title) ? 'front' : ''}"><button class="go" data-action="novel-read" data-volume="${v.volume}" data-chapter="${i}" data-pct="${here ? at.pct : 0}">
          <b>${esc(title)}</b><span>Volume ${v.volume} · ${i + 1} of ${v.chapters.length}</span>${here ? `<i class="saved">${at.pct ? `${at.pct}% read` : 'Up next'}</i>` : seen ? '<i class="read">Read</i>' : ''}</button></div>`
      }).join('')}</div></details>`).join('')}</div></section>`
  return html
}

// ----- Web novels (#/manga/wn-<slug>): read chapter by chapter from the site -----

export async function webNovelPage(slug) {
  const [b, list] = await Promise.all([api(`/api/webnovels/book?id=${encodeURIComponent(slug)}`), api('/api/progress').catch(() => [])])
  const p = list.find((x) => x.id === `wn-${slug}`)
  let at = p ? { n: Number(p.episode) || 1, pct: p.finished ? 0 : p.position || 0 } : null
  if (p?.finished) at = p.next ? { n: p.next.episode, pct: 0 } : { n: Math.min(b.count, at.n + 1), pct: 0 }
  const go = at || { n: 1, pct: 0 }
  const ranges = Array.from({ length: Math.ceil(b.count / 100) }, (_, i) => [i * 100 + 1, Math.min(b.count, i * 100 + 100)])
  let html = hero([{ background: b.cover, title: b.title }], { short: true })
  html += `<div class="content"><div class="title-top">
    <div class="cover" ${bg(b.cover)}></div>
    <div class="head">
      <h1>${esc(b.title)}</h1>
      <div class="chips" style="display:flex;flex-wrap:wrap;gap:8px"><span class="chip">Web novel</span><span class="chip">${b.count} chapters</span><span class="chip">From ${esc(b.siteName)}</span></div>
    </div>
  </div>
  <div class="title-head">
    ${b.description ? `<p class="description" style="white-space:pre-line">${esc(b.description)}</p>` : ''}${(b.description || '').length > 240 ? '<button class="more-btn" data-action="more">More</button>' : ''}
    ${b.author ? `<div class="people">By ${esc(b.author)}</div>` : ''}
  </div>
  <div class="buttons">
    <button class="btn primary" data-action="webnovel-read" data-slug="${esc(slug)}" data-n="${go.n}" data-pct="${go.pct}">${icons.manga}${at ? `Continue · Chapter ${go.n}` : 'Read'}</button>
    ${at ? '' : planBig({ id: `wn-${slug}`, type: 'webnovel', name: b.title, poster: b.cover, background: b.cover })}
    ${at && go.pct ? `<span class="list-count">${go.pct}% read</span>` : ''}
  </div>
  <section class="section"><div class="section-head"><h2>Chapters <span class="count">${b.count}</span></h2><span class="muted">New chapters show up here as the site adds them</span></div>
    <div class="novel-volumes">${ranges.map(([from, to]) => `<details class="novel-volume" ${go.n >= from && go.n <= to ? 'open' : ''}>
      <summary><b>Chapters ${from}–${to}</b></summary>
      <div class="chapter-list">${Array.from({ length: to - from + 1 }, (_, i) => {
        const n = from + i
        const here = at && n === go.n
        const seen = at && n < go.n
        return `<div class="chapter ${seen ? 'seen' : ''}"><button class="go" data-action="webnovel-read" data-slug="${esc(slug)}" data-n="${n}" data-pct="${here ? go.pct : 0}">
          <b>Chapter ${n}</b>${here ? `<i class="saved">${go.pct ? `${go.pct}% read` : 'Up next'}</i>` : seen ? '<i class="read">Read</i>' : ''}</button></div>`
      }).join('')}</div></details>`).join('')}</div></section></div>`
  return html
}

// "Read the novel" on a manga, manhwa or light novel page, when the site has the novel it came from.
export async function webNovelLink(m) {
  const names = [m.english, m.name, ...(m.synonyms || [])].filter(Boolean).filter((n, i, all) => all.indexOf(n) === i).slice(0, 3)
  const { novel } = await api(`/api/webnovels/of?${names.map((n) => `name=${encodeURIComponent(n)}`).join('&')}`).catch(() => ({}))
  const box = document.getElementById('webnovel-link')
  if (!novel || !box || current.manga?.id !== m.id) return
  box.innerHTML = `<a class="btn" href="#/manga/wn-${esc(novel.id)}">${icons.manga}Read the novel</a><span class="list-count">${esc(novel.title)} · web novel from ${esc(novel.siteName)}</span>`
  box.hidden = false
}

// ----- Get volumes: Nyaa's packs in the side panel -----

export function novelPanel() {
  const m = current.manga
  closeDrawer()
  const root = document.createElement('div')
  root.id = 'drawer-root'
  root.innerHTML = `<div class="drawer-backdrop" data-action="close-sources"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Get volumes">
      <div class="drawer-head" ${bg(m.background || m.poster)}>
        <div class="art" ${bg(m.poster)}></div>
        <div><b>${esc(m.name)}</b><span>Light novel volumes (EPUB) from Nyaa</span></div>
        <button class="pbtn close" data-action="close-sources" aria-label="Close">${icons.close}</button>
      </div>
      <div class="drawer-list"><div id="novel-packs"><div class="skeleton" style="height:120px;border-radius:12px"></div></div></div>
    </aside>`
  document.body.append(root)
  root.querySelector('.close').focus()
  fillPacks(m)
}

async function fillPacks(m) {
  const box = () => (current.manga?.id === m.id ? document.getElementById('novel-packs') : null)
  let packs = []
  try {
    packs = (await api(`/api/novels/${m.id}/packs`)).packs
  } catch (error) {
    if (box()) box().innerHTML = `<p class="empty">Couldn't reach Nyaa: ${esc(error.message)}</p>`
    return
  }
  if (!box()) return
  current.novel = { packs, pack: null, contents: null, shelf: m.shelf.map((v) => v.volume) }
  box().innerHTML = !packs.length ? '<p class="empty">No English EPUB packs found on Nyaa for this light novel.</p>'
    : `<label class="list-status pack-pick"><span>Pack</span><select data-change="novel-pack" aria-label="Pack">
        ${packs.map((p, i) => `<option value="${i}">${esc(p.title.slice(0, 90))} · ${p.seeders} seeders · ${esc(p.size)}</option>`).join('')}</select></label>
      <div id="novel-contents"><p class="muted">Looking inside the pack…</p></div>`
  if (packs.length) showNovelPack(0)
}

export async function showNovelPack(i) {
  const pack = current.novel.packs[i]
  current.novel.pack = pack
  const box = document.getElementById('novel-contents')
  if (!box) return
  box.innerHTML = '<p class="muted">Looking inside the pack… (this can take up to a minute)</p>'
  let c
  try {
    c = await api(`/api/novels/volumes?hash=${pack.infoHash}&title=${encodeURIComponent(pack.title)}`, undefined, { wait: 90000 })
  } catch (error) {
    if (current.novel.pack === pack) box.innerHTML = `<p class="empty">${esc(error.message)} Try another pack.</p>`
    return
  }
  if (current.novel.pack !== pack || !document.getElementById('novel-contents')) return
  current.novel.contents = c
  if (!c.volumes.length) {
    box.innerHTML = '<p class="empty">There are no EPUB volumes Kotatsu can tell apart in this pack. Try another pack.</p>'
    return
  }
  const have = new Set(current.novel.shelf)
  const missing = c.volumes.filter((v) => !have.has(v.volume))
  box.innerHTML = `${missing.length > 1 ? `<div class="buttons" style="margin-bottom:10px"><button class="btn small primary" data-action="novel-download-all">${icons.download}All ${missing.length} volumes</button></div>` : ''}
    <div class="chapter-list">${c.volumes.map((v) => `<div class="chapter"><div class="go" style="cursor:default"><b>Volume ${v.volume}</b><span title="${esc(v.name)}">${gb(v.size)} · ${esc(v.name.replace(/\.epub$/i, '').slice(0, 70))}</span></div>
      ${have.has(v.volume) ? '<span class="dl" title="On your PC">✓</span>' : `<button class="dl" data-action="novel-download" data-volume="${v.volume}" aria-label="Download volume ${v.volume}">${icons.download}</button>`}</div>`).join('')}</div>`
}

export async function downloadNovel(which) {
  const m = current.manga
  const { pack, contents, shelf } = current.novel
  const have = new Set(shelf)
  const vols = which === 'all' ? contents.volumes.filter((v) => !have.has(v.volume)) : contents.volumes.filter((v) => v.volume === Number(which))
  const { queued } = await api(`/api/novels/${m.id}/download`, { infoHash: pack.infoHash, volumes: vols.map((v) => ({ volume: v.volume, idx: v.idx })) })
  for (const n of queued) current.novel.shelf.push(n)
  toast(queued.length ? `Downloading ${queued.length} volume${queued.length === 1 ? '' : 's'} of ${m.name}. They appear on this page once they're done.` : 'Those volumes are already on your PC.', 'good')
}

// ----- The reader -----
// One chapter at a time as text: a comfortable line length, your font size and line spacing, dark background.

const SIZES = [15, 16, 17, 18, 19, 20, 22, 24, 26, 28, 32]
const SPACINGS = [1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2, 2.2]
const pickNear = (list, v, fallback) => (list.includes(v) ? v : fallback)

// A light novel's EPUB volumes on your PC.
export async function openNovel(id, volume, index = 0, startPct = 0) {
  if (!current.manga || current.manga.id !== Number(id)) current.manga = await api(`/api/manga/${id}`)
  const m = current.manga
  return readText({
    name: m.name,
    chapter: async (volumeNumber, chapterIndex) => {
      // The last chapter of the volume before, when going back past a volume's start.
      if (chapterIndex < 0) chapterIndex = (await api(`/api/novels/${m.id}/chapter?volume=${volumeNumber}&chapter=0`)).chapters.length - 1
      return api(`/api/novels/${m.id}/chapter?volume=${volumeNumber}&chapter=${chapterIndex}`)
    },
    label: (c) => `Volume ${c.volume} · ${c.title}`,
    last: "That's the last chapter on your PC.",
    progress: (state, pct) => ({
      id: `mgn${m.id}`, type: 'manga-novel', anilistId: m.id, name: m.originalName || m.name, english: m.english || '', poster: m.poster, background: m.background || m.poster,
      videoId: `mgn${m.id}:${state.volume}:${state.index}`, episode: state.volume, episodeName: state.title || '', episodes: null,
      position: pct, duration: 100,
    }),
  }, volume, index, startPct)
}

// A web novel, chapter by chapter from the site (chapter n is index n - 1 of one long "volume").
export async function openWebNovel(slug, number = 1, startPct = 0) {
  const b = await api(`/api/webnovels/book?id=${encodeURIComponent(slug)}`)
  const names = (count) => Array.from({ length: count }, (_, i) => `Chapter ${i + 1}`)
  return readText({
    name: b.title,
    chapter: async (volumeNumber, chapterIndex) => {
      const c = await api(`/api/webnovels/chapter?id=${encodeURIComponent(slug)}&n=${chapterIndex + 1}`)
      return { volume: 1, index: c.number - 1, chapters: names(c.count), volumes: [1], title: c.title, html: c.html }
    },
    label: (c) => c.title,
    last: "That's the newest chapter. Come back later for more.",
    progress: (state, pct) => ({
      id: `wn-${slug}`, type: 'manga-webnovel', name: b.title, english: '', poster: b.cover, background: b.cover,
      videoId: `wn-${slug}:${state.index + 1}`, episode: state.index + 1, episodeName: state.title || '', episodes: state.chapters.length,
      position: pct, duration: 100,
    }),
  }, 1, Math.max(0, Number(number) - 1), startPct)
}

// The text reader itself. `src` says where chapters come from and how your place is saved.
async function readText(src, volume, index = 0, startPct = 0) {
  const look = {
    size: pickNear(SIZES, Number(localStorage.getItem('novelSize')), document.documentElement.classList.contains('phone') ? 18 : 20),
    spacing: pickNear(SPACINGS, Number(localStorage.getItem('novelSpacing')), 1.7),
    serif: localStorage.getItem('novelSerif') !== '0',
  }
  const state = { volume: Number(volume), index: Number(index) || 0, pct: 0, chapters: [], volumes: [], closed: false }
  const root = document.getElementById('player-root')
  root.innerHTML = `<div class="reader novel-reader" tabindex="-1">
    <div class="reader-top">
      <button class="pbtn" data-r="close" aria-label="Back">${icons.back}</button>
      <div class="names"><b>${esc(src.name)}</b><span class="chapter-name"></span></div>
      <div class="grow"></div>
      <button class="pbtn look-btn" data-r="look" aria-label="Text settings" aria-expanded="false" title="Text size and spacing">Aa</button>
      <button class="pbtn" data-r="fullscreen" aria-label="Full screen">${icons.fullscreen}</button>
      <div class="novel-look" hidden>
        <div class="look-row"><span>Text size</span><div class="zoom" role="group" aria-label="Text size">
          <button data-r="size-down" aria-label="Smaller text">A−</button><b class="look-size"></b><button data-r="size-up" aria-label="Bigger text">A+</button></div></div>
        <div class="look-row"><span>Line spacing</span><div class="zoom" role="group" aria-label="Line spacing">
          <button data-r="space-down" aria-label="Less space between lines">−</button><b class="look-spacing"></b><button data-r="space-up" aria-label="More space between lines">+</button></div></div>
        <div class="look-row"><span>Font</span><div class="zoom" role="group" aria-label="Font">
          <button data-r="serif" class="look-serif">Serif</button><button data-r="sans" class="look-sans">Sans</button></div></div>
      </div>
    </div>
    <div class="reader-body"><div class="novel-scroll"><div class="status"><div class="spinner"></div><span>Loading…</span></div></div></div>
    <div class="reader-bottom">
      <button class="pbtn" data-r="prev-chapter">‹ <span>Previous</span></button>
      <div class="novel-meter" aria-hidden="true"><i></i></div>
      <span class="page-count"></span>
      <button class="pbtn" data-r="next-chapter"><span>Next</span> ›</button>
    </div>
  </div>`
  const el = root.querySelector('.reader')
  const scroller = el.querySelector('.novel-scroll')
  const panel = el.querySelector('.novel-look')
  el.focus()

  function applyLook() {
    el.style.setProperty('--novel-size', `${look.size}px`)
    el.style.setProperty('--novel-spacing', String(look.spacing))
    el.classList.toggle('sans', !look.serif)
    el.querySelector('.look-size').textContent = `${look.size}`
    el.querySelector('.look-spacing').textContent = look.spacing.toFixed(1)
    el.querySelector('.look-serif').classList.toggle('on', look.serif)
    el.querySelector('.look-sans').classList.toggle('on', !look.serif)
    localStorage.setItem('novelSize', String(look.size))
    localStorage.setItem('novelSpacing', String(look.spacing))
    localStorage.setItem('novelSerif', look.serif ? '1' : '0')
  }
  // Changing the text keeps you at the same place in the chapter.
  function relook(change) {
    const pct = readPct()
    change()
    applyLook()
    scrollToPct(pct)
  }
  applyLook()

  // Next and previous go across volumes too (the first chapter of the next volume on your PC).
  const neighbour = (step) => {
    if (step > 0 && state.index + 1 < state.chapters.length) return { volume: state.volume, index: state.index + 1 }
    if (step < 0 && state.index > 0) return { volume: state.volume, index: state.index - 1 }
    const at = state.volumes.indexOf(state.volume)
    const v = state.volumes[at + step]
    return v === undefined ? null : { volume: v, index: step > 0 ? 0 : -1 }
  }

  const readPct = () => {
    const max = scroller.scrollHeight - scroller.clientHeight
    return max <= 0 ? 1 : Math.min(1, Math.max(0, scroller.scrollTop / max))
  }
  const scrollToPct = (pct) => { scroller.scrollTop = pct * Math.max(0, scroller.scrollHeight - scroller.clientHeight) }

  async function load(volumeNumber, chapterIndex, pct = 0) {
    scroller.innerHTML = '<div class="status"><div class="spinner"></div><span>Loading…</span></div>'
    let c
    try {
      c = await src.chapter(volumeNumber, chapterIndex)
    } catch (error) {
      scroller.innerHTML = `<div class="status"><span>Couldn't open this chapter: ${esc(error.message)}</span></div>`
      return
    }
    if (state.closed) return
    Object.assign(state, { volume: c.volume, index: c.index, chapters: c.chapters, volumes: c.volumes, title: c.title })
    el.querySelector('.chapter-name').textContent = src.label(c)
    const next = neighbour(1)
    scroller.innerHTML = `<article class="novel-text" lang="en">${c.html || '<p class="muted">This part has no text.</p>'}</article>
      <div class="novel-end">${next ? `<button class="btn primary" data-r="next-chapter">Next: ${next.volume !== c.volume ? `Volume ${next.volume}` : esc(c.chapters[next.index])}</button>` : `<span class="muted">${esc(src.last)}</span>`}</div>`
    el.querySelector('[data-r="prev-chapter"]').disabled = !neighbour(-1)
    el.querySelector('[data-r="next-chapter"]').disabled = !next
    // Pictures change the height as they load; the saved place is found again once they have.
    scroller.scrollTop = 0
    if (pct > 0) {
      const settle = () => scrollToPct(pct / 100)
      requestAnimationFrame(settle)
      for (const img of scroller.querySelectorAll('img')) if (!img.complete) img.addEventListener('load', settle, { once: true })
      setTimeout(() => { for (const img of scroller.querySelectorAll('img')) img.removeEventListener('load', settle) }, 4000)
    }
    show()
    save()
  }

  function show() {
    const pct = Math.round(readPct() * 100)
    state.pct = pct
    el.querySelector('.page-count').textContent = state.chapters.length ? `${pct}% · ${state.index + 1} of ${state.chapters.length}` : ''
    el.querySelector('.novel-meter i').style.width = `${pct}%`
  }

  async function save(done = false) {
    if (!state.chapters.length) return
    const pct = done ? 100 : Math.max(1, state.pct)
    await api('/api/progress', src.progress(state, pct)).catch(() => null)
  }

  let saveTimer = null
  let lastTop = 0
  scroller.addEventListener('scroll', () => {
    show()
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => save(), 1200)
    // The bars slide away while you read down and come back when you scroll up or reach the end.
    const down = scroller.scrollTop > lastTop + 4
    const up = scroller.scrollTop < lastTop - 4
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 40
    if (down && scroller.scrollTop > 80 && !atEnd && panel.hidden) el.classList.add('bars-hidden')
    else if (up || atEnd || scroller.scrollTop < 80) el.classList.remove('bars-hidden')
    if (down || up) lastTop = scroller.scrollTop
  }, { passive: true })
  el.addEventListener('mousemove', (e) => { if (e.clientY < 70 || e.clientY > window.innerHeight - 60) el.classList.remove('bars-hidden') })
  // A tap in the text (not on a picture or link) brings the bars back or hides them, like an e-reader.
  scroller.addEventListener('click', (e) => {
    if (e.target.closest('button, a')) return
    if (!panel.hidden) return togglePanel(false)
    el.classList.toggle('bars-hidden')
  })

  function go(step) {
    const n = neighbour(step)
    if (!n) return toast(step > 0 ? src.last : "That's the first chapter.")
    if (step > 0) save(true)
    load(n.volume, n.index)
  }

  function togglePanel(open = panel.hidden) {
    panel.hidden = !open
    el.querySelector('.look-btn').setAttribute('aria-expanded', String(open))
    if (open) el.classList.remove('bars-hidden')
  }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-r]')
    if (!b) return
    const r = b.dataset.r
    if (r === 'close') close()
    else if (r === 'next-chapter') go(1)
    else if (r === 'prev-chapter') go(-1)
    else if (r === 'fullscreen') window.kotatsu?.toggleFullscreen?.()
    else if (r === 'look') togglePanel()
    else if (r === 'size-up') relook(() => { look.size = SIZES[Math.min(SIZES.length - 1, SIZES.indexOf(look.size) + 1)] })
    else if (r === 'size-down') relook(() => { look.size = SIZES[Math.max(0, SIZES.indexOf(look.size) - 1)] })
    else if (r === 'space-up') relook(() => { look.spacing = SPACINGS[Math.min(SPACINGS.length - 1, SPACINGS.indexOf(look.spacing) + 1)] })
    else if (r === 'space-down') relook(() => { look.spacing = SPACINGS[Math.max(0, SPACINGS.indexOf(look.spacing) - 1)] })
    else if (r === 'serif') relook(() => { look.serif = true })
    else if (r === 'sans') relook(() => { look.serif = false })
  })

  function onKey(e) {
    if (e.target.matches('select, input')) return
    const page = 0.85 * scroller.clientHeight
    if (e.key === 'Escape') { if (!panel.hidden) togglePanel(false); else close() }
    else if (e.key === ' ' || e.key === 'PageDown') scroller.scrollBy({ top: e.shiftKey ? -page : page, behavior: 'smooth' })
    else if (e.key === 'PageUp') scroller.scrollBy({ top: -page, behavior: 'smooth' })
    else if (e.key === 'ArrowDown') scroller.scrollBy({ top: 0.3 * scroller.clientHeight, behavior: 'smooth' })
    else if (e.key === 'ArrowUp') scroller.scrollBy({ top: -0.3 * scroller.clientHeight, behavior: 'smooth' })
    else if (e.key === 'Home') scroller.scrollTo({ top: 0 })
    else if (e.key === 'End') scroller.scrollTo({ top: scroller.scrollHeight })
    else if (e.key === 'ArrowRight') go(1)
    else if (e.key === 'ArrowLeft') go(-1)
    else if ((e.key === '+' || e.key === '=') && !e.altKey) relook(() => { look.size = SIZES[Math.min(SIZES.length - 1, SIZES.indexOf(look.size) + 1)] })
    else if ((e.key === '-' || e.key === '_') && !e.altKey) relook(() => { look.size = SIZES[Math.max(0, SIZES.indexOf(look.size) - 1)] })
    else if (e.key === 'f') window.kotatsu?.toggleFullscreen?.()
    else return
    e.preventDefault()
  }
  document.addEventListener('keydown', onKey)

  function close() {
    window.kotatsu?.leaveFullscreen?.()
    if (state.closed) return
    clearTimeout(saveTimer)
    save()
    state.closed = true
    document.removeEventListener('keydown', onKey)
    root.innerHTML = ''
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }

  await load(state.volume, state.index, Number(startPct) || 0)
}
