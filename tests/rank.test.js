// Which source Play picks first: quality preference, seeders, dubs, cam copies, raws, and what the phone can decode.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers.js'
const { rankStreams, scoreStream } = await import('../server/media.js')
const { settings } = await import('../server/store.js')

const s = (quality, seeders, release = '', extra = {}) => ({ quality, seeders, release, filename: release, size: '2 GB', flags: '', ...extra })
const best = (list, o) => rankStreams(list, o)[0]

test('1080p is preferred by default, even over a busier 720p', () => {
  delete settings.quality
  assert.equal(best([s('720p', 150, 'Show.720p'), s('1080p', 60, 'Show.1080p')]).quality, '1080p')
})

test('the quality setting changes the pick', () => {
  const list = [s('720p', 80, 'a'), s('1080p', 80, 'b'), s('4k', 80, 'c')]
  settings.quality = '4k'; assert.equal(best(list).quality, '4k')
  settings.quality = '720'; assert.equal(best(list).quality, '720p')
  delete settings.quality
})

test('almost no seeders, cinema cams and foreign-only dubs go to the back', () => {
  const good = s('1080p', 40, 'Movie.2024.1080p.WEB')
  assert.equal(best([s('1080p', 1, 'Movie.1080p'), good]), good)
  assert.equal(best([s('1080p', 200, 'Movie.2024.HDCAM'), good]), good)
  assert.equal(best([s('1080p', 200, 'Movie.1080p', { flags: 'Italian' }), good]), good)
})

test('dual audio beats a plain release of the same quality; raws come last', () => {
  const dual = s('1080p', 50, '[Group] Show Dual Audio 1080p')
  assert.equal(best([s('1080p', 50, '[Group] Show 1080p'), dual]), dual)
  assert.ok(scoreStream(s('1080p', 50, 'Show RAW 1080p')) < scoreStream(s('1080p', 50, 'Show 1080p')))
})

test("on the phone, HEVC it can't decode is passed over", () => {
  settings.deviceCodecs = { hevc: false, hevc10: false, av1: false, avc10: false }
  const avc = s('1080p', 30, 'Show.1080p.x264')
  assert.equal(best([s('1080p', 150, 'Show.1080p.x265'), avc]), avc)
  delete settings.deviceCodecs
})

test('a film made in English: a busier plain copy beats a dual-audio one made for another country', () => {
  delete settings.quality
  const yify = s('1080p', 120, 'Captain Phillips (2013) 1080p BrRip x264 - YIFY')
  const dual = s('1080p', 52, 'Capitão.Phillips.2013.WEB-DL.1080p.x264.DUAL.5.1', { flags: 'English · Portuguese' })
  assert.equal(best([dual, yify], { country: 'United States, United Kingdom' }), yify)
})
