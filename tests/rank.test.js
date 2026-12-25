// Which source Play picks first: quality preference, seeders, dubs, cam copies, raws, and what the phone can decode.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers.js'
const { rankStreams, scoreStream, pickLive } = await import('../server/media.js')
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

test('same quality: more seeders is the pick, however the first seconds of connecting went', () => {
  delete settings.quality
  const busy = s('1080p', 68, 'The Woman King 2022 1080p WEBRip', { infoHash: 'busy' })
  const quiet = s('1080p', 10, 'Amazing Films 10 - Mp4 x264 AC3 1080p', { infoHash: 'quiet' })
  const ranked = rankStreams([quiet, busy])
  const pick = (busyPeers, quietPeers, seconds) => pickLive(ranked, (h) => ({ ready: true, since: 1000, peers: h === 'busy' ? busyPeers : quietPeers }), {}, seconds * 1000)
  assert.equal(pickLive(ranked, () => null), busy)
  assert.equal(pick(0, 3, 2), busy) // only just started connecting
  assert.equal(pick(8, 12, 60), busy) // working fine, so it stays
  assert.equal(pick(1, 12, 60), quiet) // had its chance and almost nobody is there
  assert.equal(pickLive([], () => null), null)
  assert.equal(rankStreams([s('1080p', 250, 'a'), s('1080p', 900, 'b')])[0].seeders, 900)
})

test('an episode of a show: a much smaller copy at the same quality wins while plenty share it', () => {
  delete settings.quality
  const flags = 'English · Japanese · Russian'
  const big = s('1080p', 637, 'Harry Potter S01E02 1080p WEB H264-CAKES', { size: '4.05 GB', flags })
  const small = s('1080p', 184, 'Harry.Potter.S01E02.1080p.10bit.WEBRip.6CH.x265.HEVC-PSA', { size: '887.2 MB', flags })
  const o = { country: 'United States, United Kingdom', episode: true }
  assert.equal(best([big, small], o), small)
  assert.equal(best([big, { ...small, seeders: 30 }], o).seeders, 637) // too few people for it
  assert.equal(best([big, small], { country: o.country }), big) // films keep going by seeders
  const smaller720 = s('720p', 637, 'Harry Potter S01E02 720p', { size: '700 MB', flags })
  assert.equal(best([big, smaller720], o), big) // never a lower quality for the size
  settings.deviceCodecs = { hevc: true, hevc10: false, av1: false, avc10: false }
  assert.equal(best([big, small], o), big) // a phone that can't decode 10-bit HEVC
  delete settings.deviceCodecs
})
