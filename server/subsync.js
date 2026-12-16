// Lines downloaded subtitles up with the dialogue. OpenSubtitles files are often made for another release, so they can
// run early or late by many seconds; nobody can tell when it's a language they don't speak (Captain Phillips' Somali
// scenes ran 24.7 s early, user saw it 2026-12-16, and asked for it to just work).
//
// How: dialogue sits in the middle of a stereo mix while music and effects spread to the sides, so "middle louder than
// sides" marks speech well. Each possible delay (−60 to +60 s) is scored by how much of that the subtitle lines cover;
// the best one is used when it stands out clearly from no delay and both halves of the video agree on it.
// Eight 4-minute stretches spread through the video are read (side by side), not the whole file: a few seconds
// instead of 25 for a 2 GB film.
import { spawn } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'

const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked')
const SR = 8000 // samples a second: speech is well below 4 kHz
const HOP = 400 // 50 ms frames
const FPS = SR / HOP
const PIECES = 8
const PIECE = 240 // seconds

// The speech-likeness of every 50 ms of one stretch of the audio, with slow loudness changes taken out.
function speechPiece(filePath, from, length) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-ss', String(from), '-t', String(length), '-i', filePath, '-vn', '-map', '0:a:0',
      '-af', `highpass=f=250,lowpass=f=3500,aresample=${SR}`, '-ac', '2', '-f', 's16le', '-']
    const child = spawn(FFMPEG, args, { windowsHide: true })
    const feat = []
    let carry = Buffer.alloc(0), mid = 0, side = 0, n = 0
    child.stdout.on('data', (chunk) => {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const whole = buf.length - (buf.length % 4)
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + whole))
      for (let i = 0; i < pcm.length; i += 2) {
        const l = pcm[i], r = pcm[i + 1]
        mid += ((l + r) / 2) ** 2
        side += ((l - r) / 2) ** 2
        if (++n === HOP) {
          feat.push(Math.log10((mid + 1) / (side + 1)) + 0.3 * Math.log10(mid + 1))
          mid = side = n = 0
        }
      }
      carry = buf.subarray(whole)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`))
      const W = 10 * FPS, out = new Float64Array(feat.length)
      let acc = 0
      for (let f = 0; f < feat.length; f++) {
        acc += feat[f]
        if (f >= W) acc -= feat[f - W]
        out[f] = feat[f] - acc / Math.min(f + 1, W)
      }
      resolve(out)
    })
  })
}

// The whole video's length of frames: the stretches read, and which frames those are (the rest count for nothing).
async function speechTrack(filePath, duration) {
  const frames = Math.ceil(duration * FPS)
  const value = new Float64Array(frames), have = new Uint8Array(frames)
  const starts = duration <= PIECES * PIECE
    ? [0]
    : Array.from({ length: PIECES }, (_, i) => Math.round(((duration - PIECE) * (i + 0.5)) / PIECES))
  const length = starts.length === 1 ? duration : PIECE
  const pieces = await Promise.all(starts.map((s) => speechPiece(filePath, s, length)))
  starts.forEach((s, k) => {
    const at = Math.round(s * FPS)
    pieces[k].forEach((v, i) => { if (at + i < frames) { value[at + i] = v; have[at + i] = 1 } })
  })
  // Running totals, so a line's share of speech is one subtraction however long it is.
  const sums = new Float64Array(frames + 1), counts = new Float64Array(frames + 1)
  for (let i = 0; i < frames; i++) { sums[i + 1] = sums[i] + value[i]; counts[i + 1] = counts[i] + have[i] }
  return { sums, counts }
}

function coverage({ sums, counts }, cues, delay) {
  const last = sums.length - 1
  let sum = 0, count = 0
  for (const c of cues) {
    const a = Math.max(0, Math.round((c.start + delay) * FPS)), b = Math.min(last, Math.round((c.end + delay) * FPS))
    if (b > a) { sum += sums[b] - sums[a]; count += counts[b] - counts[a] }
  }
  return count > FPS * 20 ? sum / count : -Infinity // too little speech under the lines read to judge
}

// The delay (seconds, + = later) that lines the cues up with the speech, or 0 when nothing stands out.
export async function findDelay(filePath, cues, duration) {
  if (!filePath || cues.length < 30 || !(duration > 120)) return { delay: 0 }
  const track = await speechTrack(filePath, duration)
  const best = (list) => {
    let top = { delay: 0, score: -Infinity }
    for (let d = -600; d <= 600; d++) {
      const score = coverage(track, list, d / 10)
      if (score > top.score) top = { delay: d / 10, score }
    }
    return top
  }
  const all = best(cues)
  const atZero = coverage(track, cues, 0)
  const half = cues.filter((c) => c.start < duration / 2)
  const [a, b] = [best(half), best(cues.filter((c) => c.start >= duration / 2))]
  const agree = [a, b].every((h) => h.score === -Infinity || Math.abs(h.delay - all.delay) <= 1.5) && (a.score > -Infinity || b.score > -Infinity)
  const clear = all.score - atZero > 0.05
  return { delay: agree && clear && Math.abs(all.delay) >= 0.5 ? all.delay : 0, found: all.delay, score: all.score, atZero, halves: [a.delay, b.delay] }
}
