// "Because you watched" only comes from what you got to the end of.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
const at = (path) => new URL(path, import.meta.url).href
const title = (id, more) => ({ id, name: id, type: 'series', updated: 1, finished: true, next: null, ...more })
const progress = Object.fromEntries([
  title('tt1', { type: 'movie', finished: false, updated: 9 }), // stopped halfway
  title('tt2', { updated: 8, next: { videoId: 'tt2:1:3' } }), // in the middle of a show
  title('tt3', { type: 'movie', next: undefined, updated: 7 }),
  title('tt4', { updated: 6 }),
  title('al5', { type: 'anime', anilistId: 5, next: { episode: 2 }, updated: 9 }),
  title('al6', { type: 'anime', anilistId: 6 }),
].map((p) => [p.id, p]))
const asked = []
const some = Array.from({ length: 6 }, (_, i) => ({ id: 100 + i }))
mock.module(at('../server/store.js'), { namedExports: { progress, settings: { anilist: { token: 'made up' } }, loadFile: () => ({}), saveFile() {} } })
mock.module(at('../server/log.js'), { namedExports: { note() {} } })
mock.module(at('../server/seen.js'), { namedExports: { taste: () => ({ recent: [] }), isSeen: () => false } })
mock.module(at('../server/media.js'), { namedExports: { catalog: async () => [] } })
mock.module(at('../server/animeids.js'), { namedExports: { anilistFor: async () => ({}) } })
mock.module(at('../server/recs.js'), { namedExports: { becauseOf: async (s) => { asked.push(s.name); return some }, tasteGenres: () => [], popularInGenre: async () => [], newThisYear: async () => [], hasTmdb: () => false } })
mock.module(at('../server/anilist.js'), { namedExports: {
  inBackground: (work) => work(), browse: async () => [], browseManga: async () => [], myMangaList: async () => [],
  myList: async () => [{ id: 7, name: 'watching', list: { status: 'CURRENT', updated: 9 } }, { id: 8, name: 'done', list: { status: 'COMPLETED', updated: 5 } }],
  recommendationsFor: async (id) => { asked.push(id); return some },
} })
const discover = await import('../server/discover.js')

test('titles left halfway give no row', async () => {
  for (const tab of ['film', 'anime']) await discover.forTab(tab)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(asked, ['tt3', 'tt4', 8, 6])
})
