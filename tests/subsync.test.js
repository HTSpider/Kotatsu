// Subtitles lined up with the dialogue (server/subsync.js): a made-up soundtrack with "speech" in the middle of the
// stereo mix (where films put dialogue) and noise spread to the sides, and subtitle lines known to be off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const ss = await import('../server/subsync.js')

const SR = 8000
let seed = 12345
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647

// Lines every 6-14 s, each 1-4 s long, as a subtitle file has them.
function makeLines(duration) {
  const lines = []
  for (let t = 20; t < duration - 20;) {
    const length = 1 + rnd() * 3
    lines.push({ start: t, end: t + length, text: '' })
    t += length + 6 + rnd() * 8
  }
  return lines
}

// Speech (a wobbling tone, the same on both sides) where the lines say, at the video's own times; noise on the sides.
function makeSoundtrack(file, duration, spoken) {
  const n = Math.round(duration * SR)
  const data = Buffer.alloc(44 + n * 4)
  const speaking = new Uint8Array(n)
  for (const s of spoken) for (let i = Math.max(0, Math.round(s.start * SR)); i < Math.min(n, Math.round(s.end * SR)); i++) speaking[i] = 1
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const voice = speaking[i] ? 6000 * Math.sin(2 * Math.PI * (300 + 150 * Math.sin(2 * Math.PI * 3 * t)) * t) : 0
    const music = 1500 * Math.sin(2 * Math.PI * 110 * t + 2 * Math.sin(0.1 * t))
    data.writeInt16LE(Math.round(voice + music + (rnd() - 0.5) * 3000), 44 + i * 4)
    data.writeInt16LE(Math.round(voice - music + (rnd() - 0.5) * 3000), 44 + i * 4 + 2)
  }
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 4, 4); data.write('WAVE', 8); data.write('fmt ', 12)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(2, 22); data.writeUInt32LE(SR, 24)
  data.writeUInt32LE(SR * 4, 28); data.writeUInt16LE(4, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(n * 4, 40)
  fs.writeFileSync(file, data)
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-subsync-'))
test.after(() => fs.rmSync(folder, { recursive: true, force: true }))

test('a 40-minute video: lines 7 s early are moved, lines already right stay, random lines are left alone', async () => {
  const duration = 2400
  const lines = makeLines(duration)
  const file = path.join(folder, 'long.wav')
  makeSoundtrack(file, duration, lines)
  const starts = ss.stretches(duration).filter((s, i) => i % 2 === 1)
  const track = await ss.speechTrack(file, duration, starts)
  const early = lines.map((c) => ({ ...c, start: c.start - 7, end: c.end - 7 }))
  const fitted = ss.fit(track, early)
  assert.ok(Math.abs(fitted.delay - 7) <= 0.3, `moved by ${fitted.delay}`)
  assert.equal(fitted.ratio, 1)
  assert.equal(ss.fit(track, lines).delay, 0)
  const random = makeLines(duration).map((c) => ({ ...c, start: c.start + 3, end: c.end + 3 }))
  const left = ss.fit(track, random)
  assert.equal(left.delay, 0, `random lines moved by ${left.delay}`)
  assert.equal(left.ratio, 1)
})

test('lines made for a 25 fps copy are slowed to fit and moved', async () => {
  const duration = 2400
  const lines = makeLines(duration)
  const file = path.join(folder, 'pal.wav')
  makeSoundtrack(file, duration, lines)
  const track = await ss.speechTrack(file, duration, ss.stretches(duration).filter((s, i) => i % 2 === 1))
  // The same lines, timed for a copy running 4% fast, and 2 s late on top.
  const pal = lines.map((c) => ({ ...c, start: c.start * 23.976 / 25 + 2, end: c.end * 23.976 / 25 + 2 }))
  const fitted = ss.fit(track, pal)
  assert.ok(Math.abs(fitted.ratio - 25 / 23.976) < 0.001, `speed ${fitted.ratio}`)
  const back = ss.apply(pal, fitted)
  const off = back.map((c, i) => Math.abs(c.start - lines[i].start))
  assert.ok(Math.max(...off) <= 0.4, `still off by up to ${Math.max(...off).toFixed(2)} s`)
})

test('a 20-minute episode is read whole and lined up', async () => {
  const duration = 1200
  const lines = makeLines(duration)
  const file = path.join(folder, 'short.wav')
  makeSoundtrack(file, duration, lines)
  const track = await ss.speechTrack(file, duration, ss.stretches(duration))
  assert.ok(track.enough)
  const late = lines.map((c) => ({ ...c, start: c.start + 12.5, end: c.end + 12.5 }))
  assert.ok(Math.abs(ss.fit(track, late).delay + 12.5) <= 0.3)
})
