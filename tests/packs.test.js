// Finding an episode inside a season pack: the names real packs use, and the traps (samples, extras, other seasons).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { episodeInPack, animeEpisodeInPack } from '../server/packs.js'

const files = (...names) => names.map((p) => ({ path: p, name: p.split('/').pop() }))

test('show pack: SxxEyy and 4x13 names', () => {
  const pack = files('Show S04E12.mkv', 'Show S04E13.mkv', 'Show S04E130.mkv')
  assert.equal(episodeInPack(pack, 4, 13), 1)
  assert.equal(episodeInPack(files('show.4x13.720p.mkv'), 4, 13), 0)
  assert.equal(episodeInPack(files('Show.S4.E13.mkv'), 4, 13), 0)
})

test('show pack: samples, trailers and extras are never picked', () => {
  const pack = files('Show/Sample/Show S01E01 sample.mkv', 'Show/Extras/S01E01 featurette.mkv', 'Show/Show S01E01.mkv')
  assert.equal(episodeInPack(pack, 1, 1), 2)
  assert.equal(episodeInPack(files('Show S01E01.nfo', 'Show S01E01.srt'), 1, 1), -1)
})

test('show pack: Episode N inside a season folder, including spelled-out seasons', () => {
  assert.equal(episodeInPack(files('Avatar/Book Four/Episode 13.mkv', 'Avatar/Book Three/Episode 13.mkv'), 4, 13), 0)
  assert.equal(episodeInPack(files('Show/Season 2/E05.mkv', 'Show/Season 1/E05.mkv'), 1, 5), 1)
  assert.equal(episodeInPack(files('Show/S03/Episode 7.mp4'), 3, 7), 0)
})

test('show pack: another season or a missing episode gives -1', () => {
  assert.equal(episodeInPack(files('Show S03E13.mkv'), 4, 13), -1)
  assert.equal(episodeInPack(files('Show/Season 1/E05.mkv'), 2, 5), -1)
})

test('anime pack: fansub names with resolutions and versions', () => {
  const pack = files('[Group] Frieren - 12 [1080p].mkv', '[Group] Frieren - 13 [1080p].mkv', '[Group] Frieren - 13v2 [1080p].mkv')
  assert.equal(animeEpisodeInPack(pack, 13), 1)
  assert.equal(animeEpisodeInPack(files('Show E07 1080p x265 10bit.mkv'), 7), 0)
  assert.equal(animeEpisodeInPack(files('Show Episode 3.mp4'), 3), 0)
})

test('anime pack: 1080p / x264 / 10bit never read as an episode number', () => {
  assert.equal(animeEpisodeInPack(files('[Group] Show [1080p].mkv'), 1080), -1)
  assert.equal(animeEpisodeInPack(files('[Group] Show - 01 [x264 10bit].mkv'), 10), -1)
  assert.equal(animeEpisodeInPack(files('[Group] Show - 01 [x264].mkv'), 264), -1)
})

test('anime pack: creditless OP/ED and samples are skipped', () => {
  const pack = files('[Group] Show - NCOP 01.mkv', '[Group] Show - NCED 01.mkv', '[Group] Show - 01.mkv')
  assert.equal(animeEpisodeInPack(pack, 1), 2)
})
