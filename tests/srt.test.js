// Reading subtitle files: times, shifts, styling tags and fansub drawing commands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers.js'
const { parseSrt } = await import('../server/player.js')

const SRT = '1\r\n00:00:01,500 --> 00:00:03,000\r\nこんにちは\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,250\r\nSecond\nline\r\n\r\n3\r\n00:01:05,000 --> 00:01:06,000\r\nm 0 0 l 100 0 100 100\r\n'

test('reads cues with times in seconds, Windows line endings included', () => {
  const cues = parseSrt(SRT)
  assert.equal(cues.length, 2)
  assert.deepEqual([cues[0].start, cues[0].end], [1.5, 3])
  assert.equal(cues[0].text, 'こんにちは')
  assert.equal(cues[1].end, 62.25)
})

test('a shift moves every cue', () => {
  assert.equal(parseSrt(SRT, 10)[0].start, 11.5)
})

test('fansub drawing commands are left out', () => {
  assert.ok(!parseSrt(SRT).some((c) => c.text.startsWith('m ')))
})
