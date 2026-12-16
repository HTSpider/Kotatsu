// Lines downloaded subtitles up with the dialogue, and picks the subtitle file that fits it best. OpenSubtitles files
// are often made for another release, so they can run early or late by many seconds; nobody can tell when it's a
// language they don't speak (Captain Phillips' Somali scenes ran 24.7 s early, user saw it 2026-12-16 and asked for
// it to just work).
//
// How: dialogue sits in the middle of a stereo mix while music and effects spread to the sides, so "middle louder than
// sides" marks speech well. Each possible delay (−60 to +60 s) is scored by how much of that the subtitle lines cover;
// the best one is used when it stands out clearly from no delay and both halves of the video agree on it.
// Long stretches are needed: a file with only the foreign-language lines (a few hundred over two hours) had too few
// lines in eight 1-minute stretches to tell, and 4-minute ones got it right. While streaming, only stretches that have
// already downloaded are read (server.js asks the torrent), and it's tried again as more arrives.
import { spawn } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'

const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked')
const SR = 8000 // samples a second: speech is well below 4 kHz
const HOP = 400 // 50 ms frames
const FPS = SR / HOP
export const STRETCH = 240 // seconds read at a time
const RANGE = 600 // delays tried, in tenths of a second each way (60 s)

// Where stretches can start: 16 spread through the video (or the whole of a short one).
export function stretches(duration) {
  if (duration <= 8 * STRETCH) return [0]
  return Array.from({ length: 16 }, (_, i) => Math.round(((duration - STRETCH) * i) / 15))
}

// The speech-likeness of every 50 ms of one stretch of the audio, with slow loudness changes taken out.
// input: a file path, or Kotatsu's own address for a torrent (which reads only what has downloaded, when asked so).
function speechPiece(input, from, length) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-ss', String(from), '-t', String(length), '-i', input, '-vn', '-map', '0:a:0',
      '-af', `highpass=f=250,lowpass=f=3500,aresample=${SR}`, '-ac', '2', '-f', 's16le', '-']
    const child = spawn(FFMPEG, args, { windowsHide: true })
    // A read that stalls (a file being rewritten, a torrent piece that never comes) never holds the check up for long.
    const timer = setTimeout(() => child.kill(), 60000)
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
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => {
      clearTimeout(timer)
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

// The whole video's length of frames, filled in for the stretches read (starts, in seconds).
// onPiece(done, total): after each stretch is read, for a progress bar.
export async function speechTrack(input, duration, starts, onPiece = () => {}) {
  const frames = Math.ceil(duration * FPS)
  const value = new Float64Array(frames), have = new Uint8Array(frames)
  const length = starts.length === 1 && starts[0] === 0 && duration <= 8 * STRETCH ? duration : STRETCH
  const pieces = []
  let finished = 0
  onPiece(0, starts.length)
  for (let i = 0; i < starts.length; i += 4) { // four at a time
    pieces.push(...await Promise.all(starts.slice(i, i + 4).map((s) => speechPiece(input, s, length).catch(() => null)
      .finally(() => onPiece(++finished, starts.length)))))
  }
  let read = 0
  starts.forEach((s, k) => {
    if (!pieces[k]) return
    read++
    const at = Math.round(s * FPS)
    pieces[k].forEach((v, i) => { if (at + i < frames) { value[at + i] = v; have[at + i] = 1 } })
  })
  // Running totals, so a line's share of speech is one subtraction however long it is.
  const sums = new Float64Array(frames + 1), counts = new Float64Array(frames + 1)
  for (let i = 0; i < frames; i++) { sums[i + 1] = sums[i] + value[i]; counts[i + 1] = counts[i] + have[i] }
  // Enough to judge: eight stretches, or all of a short video.
  const enough = read >= 8 || (length === duration && read === 1)
  return { sums, counts, duration, read, enough }
}

// Speeds a subtitle file can be made for compared with the video: PAL copies run 4% fast (25 frames a second against
// 23.976), so lines start right and drift a few seconds every few minutes. A line at t in the file belongs at
// t * ratio + delay in the video.
const RATIOS = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25]

function coverage({ sums, counts }, cues, delay, ratio = 1) {
  const last = sums.length - 1
  let sum = 0, count = 0
  for (const c of cues) {
    const a = Math.max(0, Math.round((c.start * ratio + delay) * FPS)), b = Math.min(last, Math.round((c.end * ratio + delay) * FPS))
    if (b > a) { sum += sums[b] - sums[a]; count += counts[b] - counts[a] }
  }
  return count > FPS * 20 ? sum / count : -Infinity // too little speech under the lines read to judge
}

// How well one subtitle file fits: the speed and delay (seconds, + = later) that line it up with the speech, or none
// when nothing stands out; and how well it then fits (to choose between files). sure: enough was read to judge.
export function fit(track, cues) {
  const best = (list, ratio, around = null) => {
    // The delay is where line 0 lands, so it stays within a minute whatever the speed (the speed takes care of the drift).
    // The halves are checked within a minute of the answer found for the whole: far enough that a lucky match disagrees.
    const [lo, hi] = around === null ? [-RANGE, RANGE] : [Math.round(around * 10) - RANGE, Math.round(around * 10) + RANGE]
    let top = { delay: 0, score: -Infinity, ratio }
    const scores = []
    for (let d = lo; d <= hi; d++) {
      const score = coverage(track, list, d / 10, ratio)
      if (score > -Infinity) scores.push(score)
      if (score > top.score) top = { delay: d / 10, score, ratio }
    }
    // How far the best stands out from all the others tried: a real fit is a sharp spike, a lucky one barely sticks out.
    const mean = scores.reduce((x, y) => x + y, 0) / (scores.length || 1)
    const spread = Math.sqrt(scores.reduce((x, y) => x + (y - mean) ** 2, 0) / (scores.length || 1)) || 1
    top.z = (top.score - mean) / spread
    return top
  }
  const atZero = coverage(track, cues, 0)
  const plain = best(cues, 1)
  let all = plain
  for (const ratio of RATIOS.slice(1)) {
    const other = best(cues, ratio)
    if (other.score > all.score) all = other
  }
  if (all.ratio !== 1 && all.score - plain.score < 0.03) all = plain // a different speed has to fit clearly better
  const halves = [cues.filter((c) => c.start * all.ratio < track.duration / 2), cues.filter((c) => c.start * all.ratio >= track.duration / 2)].map((h) => best(h, all.ratio, all.delay))
  const judged = halves.filter((h) => h.score > -Infinity)
  const agree = judged.length === 2 && judged.every((h) => Math.abs(h.delay - all.delay) <= 1.5)
  const clear = all.score - atZero > 0.05
  // Tested on Captain Phillips with eight or more stretches read: real fits stood out by 4.7 to 4.9, random lines by
  // at most 3.4 (with five or six stretches they overlapped, so server.js waits for eight).
  const sharp = all.z >= 4
  const moved = agree && clear && sharp && (all.ratio !== 1 || Math.abs(all.delay) >= 0.5)
  return {
    delay: moved ? all.delay : 0, ratio: moved ? all.ratio : 1, found: all.delay, z: all.z, foundRatio: all.ratio, atZero, halves: halves.map((h) => h.delay),
    score: moved ? all.score : atZero, // how well it fits once moved (or as it is)
    sure: judged.length === 2 && track.enough,
  }
}

// The lines moved to fit.
export const apply = (cues, { delay = 0, ratio = 1 }) => (delay || ratio !== 1
  ? cues.map((c) => ({ ...c, start: +(c.start * ratio + delay).toFixed(3), end: +(c.end * ratio + delay).toFixed(3) }))
  : cues)
