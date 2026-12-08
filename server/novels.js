// Light novels: English EPUB volumes from Nyaa's "Literature - English-translated" section, downloaded with the
// torrent engine, then read as text in Kotatsu's novel reader. (The novel sites with chapter text, ranobes and
// empirenovel, sit behind bot checks, so whole volumes it is.)
// A volume's chapters come from the EPUB's own table of contents; each one is handed to the reader as clean HTML
// (paragraphs, headings, emphasis and the illustrations, nothing else).
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import * as cheerio from 'cheerio'
import { unzipSync } from 'fflate'
import * as torrents from './torrents.js'

const LIBRARY_FILE = path.join(app.getPath('userData'), 'novel-library.json')
const BOOK = /\.epub$/i

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const library = loadJson(LIBRARY_FILE, {}) // { anilistId: { volume: file } }
const saveLibrary = () => fs.writeFileSync(LIBRARY_FILE, JSON.stringify(library, null, 1))

// ----- Volume numbers out of English names -----

const plain = (name) => path.basename(String(name)).normalize('NFKC').replace(BOOK, '')

// "v01-23", "Vol 1-5", "Volumes 1-3": several volumes in one name.
export function rangeOf(name) {
  const m = /(?<![a-z])(?:v|vol\.?|volumes?)\s*0*(\d{1,3})\s*[-–~]\s*0*(\d{1,3})(?!\d)/i.exec(plain(name))
  return m && Number(m[2]) > Number(m[1]) ? [Number(m[1]), Number(m[2])] : null
}

// "v05", "Vol. 5", "Volume 05", "Vol 5.5"; else a number standing alone near the end ("Title 05 [Group]").
export function volumeOf(name) {
  const base = plain(name)
  if (rangeOf(base)) return null
  const m = /(?<![a-z])(?:v|vol\.?|volume)\s*0*(\d{1,3}(?:\.\d)?)(?![\d])/i.exec(base) || /(?:^|[\s_\-])0*(\d{1,3})(?=\s*(?:[\[(]|$))/.exec(base)
  return m ? Number(m[1]) : null
}

// ----- Finding packs on Nyaa -----

const NYAA_TRACKERS = ['http://nyaa.tracker.wf:7777/announce', 'udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce', 'udp://exodus.desync.com:6969/announce']
// The English literature section mixes in manga, audiobooks and artbooks; those are left out by their names.
const NOT_A_NOVEL = /audio ?book|\bmp3\b|\bm4b\b|\(digital|\bmanga\b|\bcomics?\b|artbook|\bcbz\b|\bcbr\b|\bpdf\b|\bAI voice\b/i
const squash = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')

const cache = new Map()
async function rss(q) {
  const url = `https://nyaa.si/?page=rss&c=3_1&f=0&q=${encodeURIComponent(q)}`
  let hit = cache.get(url)
  if (!hit || Date.now() - hit.at > 15 * 60 * 1000) {
    hit = { at: Date.now(), text: await fetch(url, { signal: AbortSignal.timeout(20000) }).then((r) => r.text()) }
    cache.set(url, hit)
  }
  return hit.text
}

// Packs for one light novel, the best first: names that are the novel's own title (not a spin-off) and then seeders.
export async function search(media) {
  const names = [...new Set([media.english, media.romaji, media.name, ...(media.synonyms || [])].filter((n) => n && /[a-z]/i.test(n)))]
  const wanted = names.map(squash).filter((n) => n.length >= 4)
  const seen = new Map()
  for (const q of names.slice(0, 3)) {
    const text = await rss(q.replace(/[:!?~]/g, ' ')).catch(() => '')
    for (const [, item] of text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const pick = (tag) => (new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(item) || [])[1] || ''
      const infoHash = pick('nyaa:infoHash').toLowerCase()
      if (!/^[0-9a-f]{40}$/.test(infoHash) || seen.has(infoHash)) continue
      const title = pick('title').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
      if (NOT_A_NOVEL.test(title)) continue
      const flat = squash(title)
      const at = wanted.map((w) => flat.indexOf(w)).filter((i) => i >= 0)
      // The title followed straight away by the publisher / group / volumes is the main series; anything else
      // after it ("- Recollections", "Redundant Reincarnation") is a side story.
      // (Letters of any script without p{...}: the phone's Node can't read that.)
      const rest = at.length ? title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u1fff\u2c00-\u2dff\u3040-\ud7ff\uf900-\ufaff\[\(]/g, '') : ''
      const main = at.length && wanted.some((w) => { const i = rest.indexOf(w); return i >= 0 && /^(?:[\[(]|v\d|vol|volume|\d|$)/.test(rest.slice(i + w.length)) })
      seen.set(infoHash, { infoHash, title, seeders: Number(pick('nyaa:seeders')) || 0, size: pick('nyaa:size'), match: main ? 2 : at.length ? 1 : 0 })
    }
    if ([...seen.values()].some((p) => p.match === 2)) break
  }
  return [...seen.values()].filter((p) => p.seeders > 0 && p.match > 0)
    .sort((a, b) => b.match - a.match || b.seeders - a.seeders).slice(0, 15)
}

// The EPUB volumes in a pack: [{ volume, idx, size, name }]
export async function contents(infoHash, packTitle = '') {
  const files = await torrents.filesIn(infoHash, NYAA_TRACKERS, 'manga')
  const books = files.filter((f) => BOOK.test(f.name)).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  const out = new Map()
  for (const f of books) {
    const n = volumeOf(f.name) ?? (books.length === 1 ? volumeOf(packTitle) ?? 1 : null)
    if (n !== null && !out.has(n)) out.set(n, { volume: n, idx: f.idx, size: f.length, name: f.name })
  }
  return { volumes: [...out.values()].sort((a, b) => a.volume - b.volume), others: books.length - out.size }
}

export function download(media, infoHash, item) {
  return torrents.open({
    infoHash, fileIdx: item.idx, trackers: NYAA_TRACKERS, title: media.name, kind: 'manga', mode: 'download',
    meta: { id: `mgn${media.id}`, type: 'manga-novel', novel: true, anilistId: media.id, name: media.name, poster: media.poster, volume: item.volume },
  })
}

torrents.whenFinished.push((job) => {
  if (job.meta?.type !== 'manga-novel' || !job.filePath) return
  ;(library[job.meta.anilistId] ||= {})[job.meta.volume] = job.filePath
  saveLibrary()
})

export function downloaded(anilistId) {
  const out = {}
  for (const [n, file] of Object.entries(library[anilistId] || {})) if (fs.existsSync(file)) out[n] = file
  return out
}
const volumesOf = (anilistId) => Object.keys(downloaded(anilistId)).map(Number).sort((a, b) => a - b)

export function forget(anilistId, volume) {
  const file = library[anilistId]?.[volume]
  if (!file) return null
  delete library[anilistId][volume]
  saveLibrary()
  books.delete(file)
  return file
}

// ----- Opening an EPUB -----

const books = new Map() // file -> { files, chapters, at } for the last few volumes opened
const posix = path.posix
const resolveIn = (from, href) => posix.normalize(posix.join(posix.dirname(from), decodeURIComponent(String(href).split('#')[0])))
const text = (bytes) => Buffer.from(bytes).toString('utf8')

function openBook(file) {
  const hit = books.get(file)
  if (hit) { hit.at = Date.now(); return hit }
  const files = unzipSync(new Uint8Array(fs.readFileSync(file)))
  const container = files['META-INF/container.xml']
  const opfPath = container && (/full-path="([^"]+)"/.exec(text(container)) || [])[1]
  if (!opfPath || !files[opfPath]) throw new Error("This EPUB can't be opened.")
  const $opf = cheerio.load(text(files[opfPath]), { xml: true })
  const manifest = new Map()
  $opf('manifest > item').each((i, el) => {
    const a = el.attribs
    manifest.set(a.id, { path: resolveIn(opfPath, a.href), type: a['media-type'] || '', props: a.properties || '' })
  })
  const spine = $opf('spine > itemref').map((i, el) => manifest.get(el.attribs.idref)).get()
    .filter((it) => it && /html/.test(it.type) && files[it.path]).map((it) => it.path)
  if (!spine.length) throw new Error('This EPUB has no pages.')

  // Its table of contents: the EPUB 3 nav page, else the older toc.ncx.
  let toc = []
  const nav = [...manifest.values()].find((it) => /\bnav\b/.test(it.props))
  if (nav && files[nav.path]) {
    const $ = cheerio.load(text(files[nav.path]))
    const list = $('nav[epub\\:type="toc"], nav#toc, nav').first()
    toc = list.find('a[href]').map((i, el) => ({ title: $(el).text().replace(/\s+/g, ' ').trim(), path: resolveIn(nav.path, el.attribs.href) })).get()
  }
  if (!toc.length) {
    const ncxId = $opf('spine').attr('toc')
    const ncx = manifest.get(ncxId) || [...manifest.values()].find((it) => /ncx/.test(it.type))
    if (ncx && files[ncx.path]) {
      const $ = cheerio.load(text(files[ncx.path]), { xml: true })
      toc = $('navPoint').map((i, el) => ({ title: $(el).children('navLabel').text().replace(/\s+/g, ' ').trim(), path: resolveIn(ncx.path, $(el).children('content').attr('src') || '') })).get()
    }
  }
  // Chapters: each contents entry runs until the next one; pages before the first (cover, title page) are one more.
  const starts = new Map()
  for (const t of toc) {
    const i = spine.indexOf(t.path)
    if (i >= 0 && !starts.has(i)) starts.set(i, t.title || `Part ${starts.size + 1}`)
  }
  let marks = [...starts].sort((a, b) => a[0] - b[0])
  if (!marks.length) marks = spine.map((p, i) => [i, `Part ${i + 1}`])
  if (marks[0][0] > 0) marks.unshift([0, 'Cover'])
  const chapters = marks.map(([start, title], i) => ({ title, pages: spine.slice(start, marks[i + 1]?.[0] ?? spine.length) }))
  const book = { files, chapters, at: Date.now() }
  books.set(file, book)
  // Only a few volumes are kept open (a volume with its pictures is tens of MB).
  if (books.size > 3) books.delete([...books].sort((a, b) => a[1].at - b[1].at)[0][0])
  return book
}

// ----- Clean chapter text -----

const KEEP = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'strong', 'i', 'b', 'u', 's', 'sub', 'sup', 'br', 'hr', 'blockquote', 'ul', 'ol', 'li', 'img', 'figure', 'figcaption', 'small', 'ruby', 'rt', 'rp', 'table', 'tbody', 'tr', 'td', 'th'])
const DROP = new Set(['script', 'style', 'link', 'meta', 'title', 'head', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'audio', 'video', 'noscript'])

function cleanPage(html, pagePath, imageUrl) {
  const $ = cheerio.load(html)
  // Covers and full-page pictures are often an <svg> holding one <image>.
  $('svg').each((i, el) => {
    const href = $(el).find('image').attr('xlink:href') || $(el).find('image').attr('href')
    $(el).replaceWith(href ? `<img src="${href.replace(/"/g, '&quot;')}">` : '')
  })
  const body = $('body').length ? $('body') : $.root()
  body.find('*').each((i, el) => {
    const tag = el.tagName?.toLowerCase()
    if (DROP.has(tag)) return $(el).remove()
    if (tag === 'div' || tag === 'section' || tag === 'article') {
      // Some books put each paragraph in a <div>: those become paragraphs.
      if (!$(el).find('p, div, h1, h2, h3, h4, h5, h6, img, blockquote, ul, ol, table').length && $(el).text().trim()) el.tagName = 'p'
      else return $(el).replaceWith($(el).contents())
    } else if (!KEEP.has(tag)) return $(el).replaceWith($(el).contents())
    const src = tag === 'img' ? el.attribs.src : null
    const alt = tag === 'img' ? el.attribs.alt : null
    for (const name of Object.keys(el.attribs)) $(el).removeAttr(name)
    if (tag === 'img') {
      if (!src || /^(?:https?:|data:|javascript:)/i.test(src)) return $(el).remove()
      $(el).attr('src', imageUrl(resolveIn(pagePath, src))).attr('alt', alt || '').attr('loading', 'lazy')
    }
  })
  return body.html() || ''
}

// Volumes on your PC and each one's chapters (titles only).
export function shelf(anilistId) {
  return volumesOf(anilistId).map((volume) => {
    try {
      return { volume, chapters: openBook(downloaded(anilistId)[volume]).chapters.map((c) => c.title) }
    } catch (error) {
      return { volume, chapters: [], problem: error.message }
    }
  })
}

// One chapter, ready to read. chapter is its place in the volume, from 0.
export function chapter(anilistId, volume, index) {
  const file = downloaded(anilistId)[volume]
  if (!file) throw new Error("That volume isn't on your PC.")
  const book = openBook(file)
  const c = book.chapters[index]
  if (!c) throw new Error("That chapter isn't in this volume.")
  const imageUrl = (p) => `/api/novels/${anilistId}/image?volume=${volume}&p=${encodeURIComponent(p)}`
  const html = c.pages.map((p) => cleanPage(text(book.files[p]), p, imageUrl)).join('\n')
  return { volume, index, title: c.title, html, chapters: book.chapters.map((x) => x.title), volumes: volumesOf(anilistId) }
}

const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' }
export function image(anilistId, volume, name) {
  const file = downloaded(anilistId)[volume]
  if (!file) return null
  const data = openBook(file).files[name]
  const type = IMAGE_TYPES[(/\.([a-z]+)$/i.exec(name) || [])[1]?.toLowerCase()]
  return data && type && type !== 'image/svg+xml' ? { type, data: Buffer.from(data) } : null
}

// The chapter after one (in this volume, else the first of the next volume on your PC). Null at the end.
export function nextChapter(anilistId, volume, index) {
  const list = shelf(anilistId)
  const v = list.find((x) => x.volume === Number(volume))
  if (v && index + 1 < v.chapters.length) return { volume: v.volume, index: index + 1, title: v.chapters[index + 1] }
  const after = list.find((x) => x.volume > Number(volume) && x.chapters.length)
  return after ? { volume: after.volume, index: 0, title: after.chapters[0] } : null
}
