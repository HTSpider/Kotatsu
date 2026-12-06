// Finding one episode's file inside a season pack. Pure functions (no Electron), so tests/packs.test.js can check them.
// Which file in a show's pack is season S episode E. Names like "S04E13", "4x13", or "E13"/"Episode 13" inside a
// folder for that season ("Season 4", "S04", "Book Four"...). Extras/samples are never picked. -1 if none.
const SEASON_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
export function episodeInPack(files, season, episode) {
  const videos = files.map((f, i) => ({ f, i, p: String(f.path || f.name) })).filter(({ f, p }) => /\.(mkv|mp4|avi|webm|m4v)$/i.test(f.name) && !/\b(sample|trailer|featurette|extras?)\b/i.test(p))
  const exact = new RegExp(`S0*${season}[\\s._-]*E0*${episode}(?!\\d)|(?<!\\d)${season}x0*${episode}(?!\\d)`, 'i')
  const hit = videos.find(({ f }) => exact.test(f.name)) || videos.find(({ p }) => exact.test(p))
  if (hit) return hit.i
  const seasonFolder = new RegExp(`(?:Season|Series|Book|Staffel|Temporada|Saison)[\\s._-]*(?:0*${season}|${SEASON_WORDS[season] || '#'})\\b|(?<![a-z\\d])S0*${season}(?![\\dE])`, 'i')
  const epOnly = new RegExp(`(?:E|EP|Episode[\\s._-]?)0*${episode}(?!\\d)`, 'i')
  const inFolder = videos.find(({ f, p }) => seasonFolder.test(p.slice(0, p.length - f.name.length)) && epOnly.test(f.name) && !/S\d+[\s._-]*E\d+/i.test(f.name))
  return inFolder ? inFolder.i : -1
}
// The same for an anime pack (numbered without seasons: "[Group] Show - 13 [1080p].mkv", "Show E13", "Episode 13").
export function animeEpisodeInPack(files, n) {
  return files.findIndex((f) => /\.(mkv|mp4|avi|webm|m4v)$/i.test(f.name) && !/\b(sample|trailer|NCOP|NCED|creditless)\b/i.test(f.name) &&
    new RegExp(`(?:E|EP|Episode ?|\\s-\\s|[\\s_.\\[(])0*${n}(?:v\\d)?(?=[\\s_.\\])\\-]|$)`, 'i').test(f.name.replace(/\b(?:1080|720|480|2160)p?\b|x26[45]|10.?bits?/gi, ' ')))
}
