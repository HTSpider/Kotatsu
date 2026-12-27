// Manga: chapters and pages from Mangapill, MangaBuddy (the sources your Seanime used) and MangaDex,
// matched to AniList, plus downloading chapters to read offline.
import fs from 'node:fs'
import path from 'node:path'
import * as cheerio from 'cheerio'
import { app, shell } from 'electron'
import { settings } from './store.js'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0 Safari/537.36'
const MAP_FILE = path.join(app.getPath('userData'), 'manga-sources.json')
const LIBRARY_FILE = path.join(app.getPath('userData'), 'manga-library.json')

const cache = new Map()
async function fetchText(url, { referer, json = false, keepFor = 10 * 60 * 1000 } = {}) {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < keepFor) return hit.value
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: json ? 'application/json' : 'text/html', ...(referer ? { Referer: referer } : {}) },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`)
  const value = json ? await response.json() : await response.text()
  cache.set(url, { at: Date.now(), value })
  return value
}

// Chapter numbers like "118.5"; null when there isn't one.
const chapterNumber = (text) => {
  const m = /chapter[\s-]*(\d+(?:[.-]\d+)?)/i.exec(text || '') || /^(\d+(?:\.\d+)?)$/.exec(String(text || '').trim())
  return m ? Number(m[1].replace('-', '.')) : null
}

// ----- The sources -----

export const SOURCES = {
  mangapill: {
    name: 'Mangapill',
    referer: 'https://mangapill.com/',
    async search(query) {
      const $ = cheerio.load(await fetchText(`https://mangapill.com/search?q=${encodeURIComponent(query)}`))
      return $('div.container div.my-3.justify-end > div').map((i, el) => {
        const link = $(el).find('a').attr('href') || ''
        return { id: link.split('/manga/')[1], title: $(el).find('div > a > div.mt-3').text().trim(), image: $(el).find('a img').attr('data-src') || '' }
      }).get().filter((r) => r.id)
    },
    async chapters(id) {
      const $ = cheerio.load(await fetchText(`https://mangapill.com/manga/${id}`))
      return $('div#chapters a').map((i, el) => {
        const title = $(el).text().trim()
        return { id: ($(el).attr('href') || '').split('/chapters/')[1], number: chapterNumber(title), title }
      }).get().filter((c) => c.id && c.number !== null).reverse()
    },
    async pages(chapterId) {
      const $ = cheerio.load(await fetchText(`https://mangapill.com/chapters/${chapterId}`, { keepFor: 60 * 60 * 1000 }))
      return $('chapter-page img').map((i, el) => $(el).attr('data-src')).get().filter(Boolean)
    },
  },

  mangabuddy: {
    name: 'MangaBuddy',
    referer: 'https://mangak.io/',
    async search(query) {
      const data = await fetchText(`https://api.mangak.io/titles/search?page=1&limit=10&q=${encodeURIComponent(query)}`, { json: true, referer: 'https://mangak.io/' })
      return (data.data?.items || []).map((item) => ({ id: `${item.id}:::${item.cv || ''}`, title: item.name, image: item.cover || '' }))
    },
    async chapters(id) {
      const [hash, cv] = id.split(':::')
      const data = await fetchText(`https://api.mangak.io/titles/${hash}/chapters${cv ? `?cv=${cv}` : ''}`, { json: true, referer: 'https://mangak.io/' })
      return (data.data?.chapters || [])
        .map((ch) => ({ id: ch.url.replace(/^\//, ''), number: chapterNumber(ch.name) ?? chapterNumber(ch.url), title: ch.name }))
        .filter((c) => c.number !== null)
        .sort((a, b) => a.number - b.number)
    },
    async pages(chapterId) {
      const html = await fetchText(`https://mangak.io/${chapterId}`, { referer: 'https://mangak.io/', keepFor: 60 * 60 * 1000 })
      const next = /<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/.exec(html)
      if (next) {
        const images = JSON.parse(next[1])?.props?.pageProps?.initialChapter?.images
        if (Array.isArray(images) && images.length) return images
      }
      return [...html.matchAll(/<img[^>]+class="[^"]*w-full h-full object-cover[^"]*"[^>]+src="([^"]+)"/gi)].map((m) => m[1])
    },
  },

  // Japanese chapters (raws). Its search wants a token from the library page, which changes now and then.
  rawkuma: {
    name: 'Rawkuma',
    referer: 'https://rawkuma.net/',
    japanese: true,
    async search(query) {
      const ask = async (fresh) => {
        if (fresh || !rawkumaNonce) {
          const page = await fetchText('https://rawkuma.net/library/', { keepFor: 0 })
          rawkumaNonce = (/nonce=([0-9a-f]+)&#038;action=search/.exec(page) || [])[1] || ''
        }
        const response = await fetch(`https://rawkuma.net/wp-admin/admin-ajax.php?nonce=${rawkumaNonce}&action=search`, {
          method: 'POST',
          headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://rawkuma.net/library/' },
          body: new URLSearchParams({ query }),
          signal: AbortSignal.timeout(20000),
        })
        if (response.status === 403 && !fresh) return ask(true)
        if (!response.ok) throw new Error(`rawkuma.net answered ${response.status}`)
        return response.text()
      }
      const $ = cheerio.load(await ask(false))
      return $('a[href*="/manga/"]').map((i, el) => {
        const link = $(el).attr('href') || ''
        const id = (/\/manga\/([^/]+)\/?$/.exec(link) || [])[1]
        return { id, title: $(el).find('h3').text().trim(), image: $(el).find('img').attr('src') || '' }
      }).get().filter((r) => r.id && r.title)
    },
    async chapters(id) {
      const $ = cheerio.load(await fetchText(`https://rawkuma.net/manga/${id}/`))
      const out = new Map()
      $(`a[href*="/manga/${id}/chapter-"]`).each((i, el) => {
        const link = $(el).attr('href') || ''
        const m = /\/chapter-([\d.]+)\.(\d+)\/?$/.exec(link)
        if (!m) return
        const n = Number(m[1])
        if (Number.isFinite(n) && !out.has(n)) out.set(n, { id: `${id}/chapter-${m[1]}.${m[2]}`, number: n, title: `Chapter ${m[1]}` })
      })
      return [...out.values()].sort((a, b) => a.number - b.number)
    },
    async pages(chapterId) {
      const html = await fetchText(`https://rawkuma.net/manga/${chapterId}/`, { keepFor: 60 * 60 * 1000 })
      return [...new Set([...html.matchAll(/<img src=["'](https:\/\/cdn\.rawkuma\.com\/[^"']+)["']/g)].map((m) => m[1]))]
    },
  },

  // WeebCentral (where MangaSee went): a big English library with plain pages, no bot check.
  weebcentral: {
    name: 'WeebCentral',
    referer: 'https://weebcentral.com/',
    async search(query) {
      const $ = cheerio.load(await fetchText(`https://weebcentral.com/search/data?text=${encodeURIComponent(query)}&sort=Best%20Match&order=Descending&official=Any&display_mode=Full%20Display`, { referer: 'https://weebcentral.com/' }))
      const seen = new Map()
      $('a[href*="/series/"]').each((i, el) => {
        const id = (/\/series\/([A-Z0-9]+\/[^/?#"]*)/.exec($(el).attr('href') || '') || [])[1]
        const title = $(el).text().trim()
        if (id && title && !seen.has(id)) seen.set(id, { id, title, image: '' })
      })
      return [...seen.values()]
    },
    async chapters(id) {
      const $ = cheerio.load(await fetchText(`https://weebcentral.com/series/${id.split('/')[0]}/full-chapter-list`, { referer: 'https://weebcentral.com/' }))
      return $('a[href*="/chapters/"]').map((i, el) => {
        const title = $(el).find('span').filter((j, s) => /^(chapter|episode)\s/i.test($(s).text().trim())).first().text().trim().split('\n')[0].trim()
        return { id: ($(el).attr('href') || '').split('/chapters/')[1], number: chapterNumber(title), title }
      }).get().filter((c) => c.id && c.number !== null).reverse()
    },
    async pages(chapterId) {
      const $ = cheerio.load(await fetchText(`https://weebcentral.com/chapters/${chapterId}/images?is_prev=False&current_page=1&reading_style=long_strip`, { referer: 'https://weebcentral.com/', keepFor: 60 * 60 * 1000 }))
      return $('img').map((i, el) => $(el).attr('src')).get().filter((u) => /^https:\/\//.test(u || ''))
    },
  },

  mangadex: {
    name: 'MangaDex',
    referer: null,
    async search(query) {
      const data = await fetchText(`https://api.mangadex.org/manga?title=${encodeURIComponent(query)}&limit=10&order[relevance]=desc`, { json: true })
      return data.data.map((m) => ({ id: m.id, title: m.attributes.title.en || Object.values(m.attributes.title)[0], anilist: m.attributes.links?.al || null, image: '' }))
    },
    async chapters(id) {
      const out = new Map()
      for (let offset = 0; offset < 5000; offset += 500) {
        const data = await fetchText(`https://api.mangadex.org/manga/${id}/feed?translatedLanguage[]=en&order[chapter]=asc&limit=500&offset=${offset}&includeExternalUrl=0`, { json: true })
        for (const c of data.data) {
          const n = Number(c.attributes.chapter)
          if (Number.isFinite(n) && !out.has(n)) out.set(n, { id: c.id, number: n, title: c.attributes.title ? `Chapter ${n}: ${c.attributes.title}` : `Chapter ${n}` })
        }
        if (data.data.length < 500) break
      }
      return [...out.values()].sort((a, b) => a.number - b.number)
    },
    async pages(chapterId) {
      const data = await fetchText(`https://api.mangadex.org/at-home/server/${chapterId}`, { json: true, keepFor: 5 * 60 * 1000 })
      return data.chapter.data.map((f) => `${data.baseUrl}/data/${data.chapter.hash}/${f}`)
    },
  },
}

let rawkumaNonce = ''

// ----- Matching an AniList manga to a source -----

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const sourceMap = loadJson(MAP_FILE, {}) // { anilistId: { source, id, title } }
const saveMap = () => fs.writeFileSync(MAP_FILE, JSON.stringify(sourceMap, null, 1))

const simple = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()
function likeness(a, b) {
  a = simple(a)
  b = simple(b)
  if (!a || !b) return 0
  if (a === b) return 1
  const grams = (s) => new Set([...Array(Math.max(s.length - 1, 1)).keys()].map((i) => s.slice(i, i + 2)))
  const x = grams(a)
  const y = grams(b)
  let both = 0
  for (const g of x) if (y.has(g)) both++
  return (2 * both) / (x.size + y.size)
}

// Finds the manga on a source by its AniList titles. Remembered once found.
export const ENGLISH = ['mangapill', 'mangabuddy', 'weebcentral', 'mangadex']
export const JAPANESE = ['rawkuma']
// Japanese chapters are matched and saved separately (key "ja123"), so they never mix with the English ones.
export const keyFor = (id, japanese) => (japanese ? `ja${id}` : String(id))

// The best search result for this manga on one site, or null (nothing close enough).
async function lookOn(key, media) {
  const titles = [...new Set([media.romaji, media.english, media.name].filter(Boolean))]
  let best = null
  for (const title of titles) {
    const results = await SOURCES[key].search(title).catch(() => [])
    for (const r of results) {
      const score = r.anilist && Number(r.anilist) === media.id ? 2 : Math.max(...titles.map((t) => likeness(t, r.title)))
      if (!best || score > best.score) best = { ...r, score }
    }
    if (best?.score >= 0.95) break
  }
  return best && best.score >= 0.6 ? { source: key, id: best.id, title: best.title } : null
}

export async function match(media, source, japanese = false) {
  const key = keyFor(media.id, japanese)
  const saved = sourceMap[key]
  if (saved && (!source || saved.source === source)) return saved
  const order = source ? [source] : japanese ? JAPANESE : ENGLISH
  for (const site of order) {
    const found = await lookOn(site, media)
    if (found) {
      sourceMap[key] = found
      saveMap()
      return found
    }
  }
  return null
}

// When the site a manga is matched to lets it down (no chapters, a missing chapter, pages that won't load: the site
// is down, blocked where you are, or matched the wrong manga), the other sites are tried in turn, and the first that
// works becomes the manga's site from then on. Gives { found, list } or null when no site has it.
export async function anotherSite(media, japanese, works) {
  const key = keyFor(media.id, japanese)
  const tried = sourceMap[key]?.source
  for (const site of japanese ? JAPANESE : ENGLISH) {
    if (site === tried) continue
    const found = await lookOn(site, media).catch(() => null)
    if (!found) continue
    const result = await works(found).catch(() => null)
    if (result) {
      sourceMap[key] = found
      saveMap()
      return { found, result }
    }
  }
  return null
}

export const savedMatch = (key) => sourceMap[key] || null
export function forgetMatch(key) {
  delete sourceMap[key]
  saveMap()
}

export function setMatch(anilistId, source, id, title) {
  sourceMap[anilistId] = { source, id, title }
  saveMap()
  return sourceMap[anilistId]
}

export async function search(source, query) {
  return SOURCES[source].search(query)
}

// Chapter lists are saved on disk: a manga page opens at once with the saved list, and new chapters are looked
// for in the background (shown next time). The first visit waits for the site.
const CHAPTERS_FILE = path.join(app.getPath('userData'), 'manga-chapters-last.json')
const savedChapters = loadJson(CHAPTERS_FILE, {})
const refreshingChapters = new Set()
let chaptersSaveLater = null
async function freshChapters(found, key) {
  const list = await SOURCES[found.source].chapters(found.id)
  if (list.length) {
    savedChapters[key] = { at: Date.now(), list }
    clearTimeout(chaptersSaveLater)
    chaptersSaveLater = setTimeout(() => fs.writeFile(CHAPTERS_FILE, JSON.stringify(savedChapters), () => {}), 2000)
  }
  return list
}

export async function chapters(found) {
  if (!found) return []
  const key = `${found.source}:${found.id}`
  const old = savedChapters[key]
  if (!old) return freshChapters(found, key)
  if (Date.now() - old.at > 15 * 60 * 1000 && !refreshingChapters.has(key)) {
    refreshingChapters.add(key)
    freshChapters(found, key).catch(() => {}).finally(() => refreshingChapters.delete(key))
  }
  return old.list
}

export async function pages(source, chapterId) {
  return SOURCES[source].pages(chapterId)
}

// Page pictures go through Kotatsu, which adds the "came from" header the sites want.
// The covers of a manga's Japanese volumes on MangaDex. Only when it's surely the same manga there. Asked once a run.
const coverSets = new Map()
export function covers(media) {
  if (!coverSets.has(media.id)) coverSets.set(media.id, findCovers(media).catch(() => { coverSets.delete(media.id); return {} }))
  return coverSets.get(media.id)
}
async function findCovers(media) {
  const same = (await SOURCES.mangadex.search(media.romaji || media.name)).find((r) => Number(r.anilist) === media.id)
  if (!same) return {}
  const out = {}
  for (let offset = 0; offset < 400; offset += 100) {
    const { data } = await fetchText(`https://api.mangadex.org/cover?manga[]=${same.id}&locales[]=ja&limit=100&offset=${offset}`, { json: true })
    for (const c of data) if (/^\d+$/.test(c.attributes.volume || '')) out[c.attributes.volume] ??= `https://uploads.mangadex.org/covers/${same.id}/${c.attributes.fileName}.512.jpg`
    if (data.length < 100) break
  }
  return out
}

export async function image(source, url) {
  if (!/^https:\/\//.test(url)) throw new Error('Bad picture address')
  const referer = SOURCES[source]?.referer
  // Picture servers drop the odd request (busy, a hiccup): a failed picture is asked for twice more before giving up.
  let last = null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, attempt * 1500))
    try {
      const response = await fetch(url, { headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) }, signal: AbortSignal.timeout(20000) })
      if (response.status === 404 || response.status === 403) throw Object.assign(new Error(`Picture answered ${response.status}`), { final: true })
      if (!response.ok) throw new Error(`Picture answered ${response.status}`)
      return { type: response.headers.get('content-type') || 'image/jpeg', data: Buffer.from(await response.arrayBuffer()) }
    } catch (error) {
      last = error
      if (error.final) break
    }
  }
  throw last
}

// ----- Downloaded chapters: { [anilistId]: { [chapter]: folder } } -----

const library = loadJson(LIBRARY_FILE, {})
const saveLibrary = () => fs.writeFileSync(LIBRARY_FILE, JSON.stringify(library, null, 1))
const IMAGE = /\.(jpe?g|png|webp|gif|avif)$/i

export function downloaded(anilistId) {
  const out = {}
  for (const [n, folder] of Object.entries(library[anilistId] || {})) if (fs.existsSync(folder)) out[n] = folder
  return out
}

export function localPages(anilistId, chapter) {
  const folder = downloaded(anilistId)[chapter]
  if (!folder) return null
  return fs.readdirSync(folder).filter((f) => IMAGE.test(f)).sort().map((f) => path.join(folder, f))
}

export function isLibraryFile(file) {
  const all = Object.values(library).flatMap((chs) => Object.values(chs))
  return all.some((folder) => path.dirname(file) === folder)
}

export const libraryIds = () => [...new Set(Object.keys(library).filter((id) => Object.keys(downloaded(id)).length).map((k) => k.replace(/^ja/, '')))]

const jobs = new Map() // key -> { key, kind:'manga', mode:'download', meta, total, done, ... }
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Manga'

// Downloads one chapter's pages into the manga folder: <Title>\Chapter 12\001.jpg
export function download(media, found, chapter, japanese = false) {
  const libraryKey = keyFor(media.id, japanese)
  const key = `manga-${libraryKey}-${chapter.number}`
  if (jobs.has(key) && !jobs.get(key).error) return jobs.get(key)
  const folder = path.join(settings.folders.manga, safeName(media.name) + (japanese ? ' (Japanese)' : ''), `Chapter ${chapter.number}`)
  const job = {
    key, kind: 'manga', mode: 'download', title: media.name, fileName: `Chapter ${chapter.number}`, filePath: folder,
    meta: { id: `${japanese ? 'mgjc' : 'mg'}${media.id}`, type: 'manga', anilistId: media.id, name: media.name, poster: media.poster, chapter: chapter.number, japanese, libraryKey },
    pages: 0, saved: 0, done: false, paused: false, error: null, added: Date.now(),
  }
  jobs.set(key, job)
  // One chapter at a time.
  queue = queue.then(async () => {
    if (!jobs.has(key)) return // cancelled while waiting
    try {
      const urls = await pages(found.source, chapter.id)
      job.pages = urls.length
      fs.mkdirSync(folder, { recursive: true })
      for (const [i, url] of urls.entries()) {
        if (!jobs.has(key)) return // cancelled part-way
        const { type, data } = await image(found.source, url)
        const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : 'jpg'
        fs.writeFileSync(path.join(folder, `${String(i + 1).padStart(3, '0')}.${ext}`), data)
        job.saved = i + 1
      }
      job.done = true
      ;(library[libraryKey] ||= {})[chapter.number] = folder
      saveLibrary()
    } catch (error) {
      job.error = error.message
    }
  })
  return job
}
let queue = Promise.resolve()

// The Downloads tab's rows for manga chapters.
export function list() {
  return [...jobs.values()].map((j) => ({
    key: j.key, title: j.title, kind: 'manga', mode: 'download', meta: j.meta, fileName: j.fileName, filePath: j.done ? j.filePath : null,
    size: j.pages, downloaded: j.saved, progress: j.pages ? j.saved / j.pages : 0, speed: 0, peers: 0, timeLeft: null,
    done: j.done, paused: false, ready: j.pages > 0, error: j.error, added: j.added, pages: j.pages,
  }))
}

// A downloaded chapter, deleted (Settings: delete downloads once you've finished them).
const TESTING = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
export function deleteChapter(libraryKey, chapter) {
  const folder = library[libraryKey]?.[chapter]
  if (!folder) return false
  // Test copies (see main.js) only delete their own test files, and never into your Recycle Bin.
  if (!TESTING) shell.trashItem(folder).catch(() => fs.rmSync(folder, { recursive: true, force: true }))
  else if (path.resolve(folder).toLowerCase().startsWith(path.resolve(app.getPath('userData')).toLowerCase() + path.sep)) fs.rmSync(folder, { recursive: true, force: true })
  delete library[libraryKey][chapter]
  saveLibrary()
  jobs.delete(`manga-${libraryKey}-${chapter}`)
  return true
}

export function removeJob(key, deleteFiles) {
  const job = jobs.get(key)
  if (!job) return false
  jobs.delete(key)
  if (deleteFiles && job.filePath) {
    fs.rmSync(job.filePath, { recursive: true, force: true })
    const chs = library[job.meta.libraryKey ?? job.meta.anilistId]
    if (chs) {
      delete chs[job.meta.chapter]
      saveLibrary()
    }
  }
  return true
}
