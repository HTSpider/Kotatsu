// Which IMDb titles are anime, and their AniList ids, from the anime-lists project (github.com/Fribb/anime-lists).
// Used so an anime that's also in the movies and shows catalogue shows up once, under Anime. The list (about 6 MB)
// is fetched once a week and kept small on disk: IMDb id -> AniList ids.
import { loadFile, saveFile } from './store.js'

const URL = 'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-mini.json'
const saved = loadFile('anime-ids.json', { at: 0, imdb: {} })
let loading = null

function refresh() {
  if (loading || Date.now() - saved.at < 7 * 86400000) return loading
  loading = fetch(URL, { signal: AbortSignal.timeout(60000) })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`anime-lists answered ${r.status}`))))
    .then((list) => {
      const imdb = {}
      for (const x of list) {
        if (!x.anilist_id) continue
        for (const id of [].concat(x.imdb_id || [])) if (/^tt\d+$/.test(id)) (imdb[id] ||= []).push(x.anilist_id)
      }
      if (Object.keys(imdb).length > 1000) {
        saved.at = Date.now()
        saved.imdb = imdb
        try { saveFile('anime-ids.json', saved) } catch { /* next time */ }
      }
    })
    .catch(() => {})
    .finally(() => { loading = null })
  return loading
}
refresh()

// The AniList ids for each of these IMDb ids that's an anime. Waits for the list only the very first time.
export async function anilistFor(imdbIds) {
  if (!Object.keys(saved.imdb).length) await refresh()
  else refresh()
  const out = {}
  for (const id of imdbIds) if (saved.imdb[id]) out[id] = saved.imdb[id]
  return out
}
