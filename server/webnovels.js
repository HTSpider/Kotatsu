// Web novels read chapter by chapter, found by name (many aren't on AniList at all, like Shadow Slave, or only as their
// comic, like Lord of the Mysteries and Pick Me Up). From WuxiaBox: a big English library with plain pages that
// answers apps like Kotatsu normally. (NovelFull, NovelHall, FreeWebNovel and the like turn apps away, so they aren't
// used.) A chapter comes back as clean HTML, paragraphs only, for the novel reader.
import * as cheerio from 'cheerio'

const BASE = 'https://www.wuxiabox.com'
const NAME = 'WuxiaBox'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'
const cache = new Map()
async function get(url, { keepFor = 10 * 60 * 1000, form = null } = {}) {
  const key = form ? `${url}?${form}` : url
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < keepFor) return hit.text
  const response = await fetch(url, {
    method: form ? 'POST' : 'GET', body: form || undefined, redirect: 'follow', signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': UA, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
  })
  if (!response.ok) throw new Error(`${NAME} answered ${response.status}`)
  const text = await response.text()
  cache.set(key, { at: Date.now(), text })
  if (cache.size > 300) cache.delete(cache.keys().next().value)
  return text
}
const absolute = (url) => (url ? new URL(url, BASE).href : '')
const flat = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;')

// Search, with the site's own search form. The closest titles first; side stories ("X: something", "X 2") after.
export async function search(q) {
  const html = await get(`${BASE}/e/search/index.php`, { form: new URLSearchParams({ show: 'title', tempid: '1', tbname: 'news', keyboard: q }).toString() })
  const $ = cheerio.load(html)
  const seen = new Map()
  $('a[href^="/novel/"]').each((i, el) => {
    const id = (/^\/novel\/([a-z0-9-]+)\.html$/i.exec($(el).attr('href') || '') || [])[1]
    const title = ($(el).attr('title') || $(el).text()).trim()
    if (!id || title.length < 2) return
    const old = seen.get(id)
    const cover = absolute($(el).find('img').attr('data-src') || $(el).find('img').attr('src') || $(el).closest('li').find('img').attr('data-src') || '')
    if (!old) seen.set(id, { id, title, cover, site: 'wuxiabox', siteName: NAME })
    else if (!old.cover && cover) old.cover = cover
  })
  const want = flat(q)
  const score = (r) => { const t = flat(r.title); return t === want ? 0 : t.startsWith(want) ? 1 : t.includes(want) ? 2 : 3 }
  return [...seen.values()].sort((a, b) => score(a) - score(b)).slice(0, 30)
}

// The site's lists, 30 a page (page 1 first), for the Web novels pill on the Manga tab: most read by default, or one
// genre, finished or still going, newest or just updated.
const ORDERS = { popular: 'onclick', newest: 'newstime', updated: 'lastdotime' }
export async function popular(page = 1, { genre, status, sort } = {}) {
  const n = Math.max(1, Math.min(500, Math.floor(Number(page) || 1)))
  const g = /^[a-z_-]{2,40}$/.test(genre || '') ? genre : 'all'
  const st = ['Completed', 'Ongoing'].includes(status) ? status : 'all'
  const $ = cheerio.load(await get(`${BASE}/list/${g}/${st}-${ORDERS[sort] || 'onclick'}-${n - 1}.html`, { keepFor: 60 * 60 * 1000 }))
  return $('li.novel-item').map((i, el) => {
    const a = $(el).find('a[href^="/novel/"]').first()
    const id = (/^\/novel\/([a-z0-9-]+)\.html$/i.exec(a.attr('href') || '') || [])[1]
    if (!id) return null
    const img = $(el).find('img').first()
    return {
      id, title: (a.attr('title') || $(el).find('.novel-title').text()).trim(),
      cover: absolute(img.attr('data-src') || img.attr('src') || ''),
      chapters: Number((/(\d+)\s*Chapters/i.exec($(el).text()) || [])[1]) || null,
      status: $(el).find('.status').first().text().trim() || null,
      site: 'wuxiabox', siteName: NAME,
    }
  }).get().filter(Boolean)
}

// A novel's page: title, cover, summary and how many chapters (they're numbered 1 to the newest, in order).
const books = new Map()
export async function book(id) {
  if (!/^[a-z0-9-]+$/i.test(id || '')) throw Object.assign(new Error('Unknown novel'), { status: 404 })
  const hit = books.get(id)
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.book
  const $ = cheerio.load(await get(`${BASE}/novel/${id}.html`, { keepFor: 30 * 60 * 1000 }))
  const numbers = $(`a[href^="/novel/${id}_"]`).map((i, el) => Number((new RegExp(`^/novel/${id}_(\\d+)\\.html$`).exec($(el).attr('href') || '') || [])[1]) || 0).get()
  const count = Math.max(0, ...numbers)
  if (!count) throw new Error(`${NAME} has no chapters for this novel`)
  const b = {
    site: 'wuxiabox', siteName: NAME, id, count,
    title: $('h1').first().text().trim() || id,
    cover: absolute($('figure img, .cover img').first().attr('data-src') || $('figure img, .cover img').first().attr('src') || ''),
    description: $('.summary .content, .summary').first().text().trim().replace(/^summary\s*/i, '').replace(/\s+\n/g, '\n').slice(0, 2000),
    author: $('[itemprop="author"]').first().text().trim(),
  }
  books.set(id, { at: Date.now(), book: b })
  return b
}

// One chapter (1 = the first): its title and its paragraphs.
const SITE_NOTE = /wuxiabox|read (it )?(at|on)|translated by|if you find any errors|support (us|the translator)/i
export async function chapter(id, number) {
  const b = await book(id)
  if (!(number >= 1 && number <= b.count)) throw Object.assign(new Error('No such chapter'), { status: 404 })
  const $ = cheerio.load(await get(`${BASE}/novel/${id}_${number}.html`, { keepFor: 60 * 60 * 1000 }))
  const body = $('.chapter-content').first()
  body.find('script, style, iframe, ins, noscript, .ads, [class*="ads"]').remove()
  const text = body.find('p').map((i, el) => $(el).text().trim()).get().filter((t) => t && !(t.length < 200 && SITE_NOTE.test(t)))
  if (!text.length) throw new Error(`${NAME} sent this chapter without its text. Try again in a little while.`)
  // The title is the heading that isn't the novel's name ("Chapter 1: Nightmare Begins").
  const heading = $('h1, h2, .chapter-title').map((i, el) => $(el).text().trim()).get().find((t) => t && flat(t) !== flat(b.title)) || `Chapter ${number}`
  // Some chapters start with their own title again: shown once.
  if (flat(text[0]) === flat(heading) || flat(text[0]).endsWith(flat(heading))) text.shift()
  return { number, title: heading.replace(/\s+/g, ' '), html: text.map((t) => `<p>${escapeHtml(t)}</p>`).join('\n'), count: b.count }
}

// The novel a manga or manhwa was made from, when the site has it under the same name (or the name with its
// subtitle cut off: the comic "Pick Me Up, Infinite Gacha" is the novel "Pick Me Up!").
export async function novelOf(names) {
  for (const name of names.filter(Boolean)) {
    const want = flat(name)
    const short = flat(name.split(/[,:(]| - /)[0])
    const found = await search(name.split(/[,:(]| - /)[0]).catch(() => [])
    const hit = found.find((r) => flat(r.title) === want) || (short.length >= 6 && found.find((r) => flat(r.title) === short))
    if (hit) return hit
  }
  return null
}
