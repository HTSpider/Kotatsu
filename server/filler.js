// Which episodes are filler (not from the manga or story at all), from animefillerlist.com. Only whole-filler episodes
// count; "mixed" ones are left alone. The list of shows is kept for a week, each show's episodes for a day, and the
// saved copy is used straight away while a fresh one is fetched.
import { loadFile, saveFile } from './store.js'

const BASE = 'https://www.animefillerlist.com'
const saved = loadFile('filler-last.json', { shows: null, showsAt: 0, episodes: {} }) // episodes: slug -> { at, filler: [] }
const save = () => { try { saveFile('filler-last.json', saved) } catch { /* next time */ } }
const squash = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/&#0?39;|&amp;/g, '').replace(/[^a-z0-9]+/g, '')
const unescape = (t) => String(t).replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')

async function page(path) {
  const r = await fetch(BASE + path, { headers: { 'User-Agent': 'Mozilla/5.0 Kotatsu' }, signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error(`animefillerlist answered ${r.status}`)
  return r.text()
}

let showsLoading = null
async function shows() {
  const fresh = saved.shows && Date.now() - saved.showsAt < 7 * 86400000
  if (!fresh && !showsLoading) {
    showsLoading = page('/shows').then((html) => {
      const list = [...html.matchAll(/<a href="\/shows\/([^"/]+)"[^>]*>([^<]+)<\/a>/g)].map(([, slug, name]) => ({ slug, name: unescape(name).trim() }))
      if (list.length > 50) { saved.shows = list; saved.showsAt = Date.now(); save() }
      return saved.shows
    }).finally(() => { showsLoading = null })
  }
  return saved.shows || showsLoading
}

// The show on animefillerlist with the same name (English or Japanese) as the AniList one. Films and OVAs never match.
async function slugFor(names) {
  const want = new Set(names.map(squash).filter((n) => n.length > 2))
  for (const s of (await shows()) || []) {
    if (/\b(films?|movies?|ovas?|specials?)\b/i.test(s.name)) continue
    const parts = [s.name, ...s.name.split(/\s*[()]\s*/)]
    if (parts.some((p) => want.has(squash(p)))) return s
  }
  return null
}

const loading = new Map()
async function fillerOf(show) {
  const have = saved.episodes[show.slug]
  if (have && Date.now() - have.at < 86400000) return have.filler
  if (!loading.has(show.slug)) {
    loading.set(show.slug, page(`/shows/${show.slug}`).then((html) => {
      // The site's list sometimes links a name to the wrong show: the page's own heading must be that show.
      const heading = /<h1>([^<]*)<\/h1>/.exec(html)?.[1] || ''
      if (squash(unescape(heading).replace(/\s*filler list\s*$/i, '')) !== squash(show.name.split(/\s*\(/)[0])) throw new Error('wrong page')
      const filler = [...html.matchAll(/<tr class="filler[^"]*" id="eps-(\d+)"/g)].map(([, n]) => Number(n))
      saved.episodes[show.slug] = { at: Date.now(), filler }
      save()
      return filler
    }).finally(() => loading.delete(show.slug)))
  }
  const job = loading.get(show.slug)
  if (have) { job.catch(() => {}); return have.filler } // the saved copy now, the fresh one next time
  return job
}

// Episode numbers that are filler, for an anime with these names. [] when the show isn't on animefillerlist.
export async function fillerEpisodes(names) {
  const show = await slugFor(names)
  return show ? fillerOf(show) : []
}
