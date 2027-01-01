// Where a manga chapter's pages are: in a volume on your PC, downloaded, or on a manga site. The reader (server.js) and
// the word count (mangawords.js) both ask here, so they always read the same pages.
import fs from 'node:fs'
import * as anilist from './anilist.js'
import * as manga from './manga.js'
import * as rawsplit from './rawsplit.js'

export const usesVolumes = (id) => manga.savedMatch(manga.keyFor(id, true))?.source === 'volumes'

// The chapters of a volume on this PC, in order.
export const volumeChapters = (id, volume) => Object.entries(rawsplit.chaptersOf(id)).filter(([, c]) => c.volume === Number(volume)).map(([n]) => Number(n)).sort((a, b) => a - b)

// Where in its volume a chapter starts.
export const firstPage = (id, chapter) => rawsplit.chaptersOf(id)[chapter]?.from || 1
export const volumeOf = (id, chapter) => rawsplit.chaptersOf(id)[chapter]?.volume
// The Japanese chapters that can be read without looking any up: the ones cut from volumes on this PC, or its site's.
export async function readableChapters(id) {
  const site = manga.savedMatch(manga.keyFor(id, true))
  const there = site && site.source !== 'volumes' ? await manga.chapters(site).catch(() => []) : []
  const found = new Map(there.map((c) => [c.number, { number: c.number, volume: c.volume }]))
  for (const [n, c] of Object.entries(rawsplit.chaptersOf(id))) found.set(Number(n), { number: Number(n), volume: c.volume })
  return [...found.values()].sort((a, b) => a.number - b.number)
}

// { files, volume } for pages on this PC (volume: cut from a volume, not a downloaded chapter), { source, urls } for
// pages on a site, or null when no site could open it.
export async function chapterPages(id, number, ja) {
  if (ja) {
    const fromVolume = await rawsplit.chapterPages(id, number)
    if (fromVolume && (usesVolumes(id) || !manga.localPages(manga.keyFor(id, true), number))) return { files: fromVolume, volume: true }
  }
  const local = manga.localPages(manga.keyFor(id, ja), number)
  if (local) return { files: local, volume: false }
  const m = await anilist.mangaMedia(id)
  // The chapter from the manga's site, or (when that site doesn't have it or won't open) from the next site that does.
  const pagesOn = async (f) => {
    const chapter = (await manga.chapters(f)).find((c) => c.number === number)
    if (!chapter) return null
    const urls = await manga.pages(f.source, chapter.id)
    return urls.length ? urls : null
  }
  let found = await manga.match(m, undefined, ja).catch(() => null)
  let urls = found ? await pagesOn(found).catch(() => null) : null
  if (!urls) {
    const other = await manga.anotherSite(m, ja, pagesOn)
    if (other) ({ found, result: urls } = other)
  }
  return urls ? { source: found, urls } : null
}

export const howMany = (pages) => (pages.files || pages.urls).length

// One page's picture. From a site it comes the same way as the reader's.
export async function pagePicture(pages, at) {
  if (pages.files) return fs.promises.readFile(pages.files[at])
  return (await manga.image(pages.source.source, pages.urls[at])).data
}
