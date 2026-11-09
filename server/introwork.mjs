// Finds intros and recaps by listening, in a worker thread so the rest of Kotatsu isn't held up.
// Each episode's audio is turned into a fingerprint (a few bits for every eighth of a second, from how loud the
// different pitches are and how that changes). The same music in two episodes gives the same run of fingerprints:
// the stretch near the start shared with the most neighbouring episodes is the intro; stretches of an episode's opening
// minutes that also appear in the previous episode are the recap ("Previously on…").
// Fingerprints are kept (a few KB each, in user-data\prints), so an episode that went to the Recycle Bin after you
// watched it can still be compared with the ones either side of it.
import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { spawn } from 'node:child_process'

const RATE = 8000
const SIZE = 2048 // samples per frame (0.256 s)
const HOP = 1024 // a frame every 0.128 s
const STEP = HOP / RATE
const BANDS = 17
const WINDOW = 600 // intros and recaps are in the first ten minutes
const FRAMES = Math.floor(WINDOW / STEP)

// rate: read the file at most this many times faster than it plays (for a stream, so the video isn't held up).
function decode(ffmpeg, file, from, seconds, rate = 0) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', ...(rate ? ['-readrate', String(rate)] : []), ...(from ? ['-ss', String(from)] : []), '-i', file,
      ...(seconds ? ['-t', String(seconds)] : []), '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1']
    const child = spawn(ffmpeg, args, { windowsHide: true })
    const chunks = []
    child.stdout.on('data', (d) => chunks.push(d))
    child.on('error', reject)
    child.on('close', () => {
      const buf = Buffer.concat(chunks)
      resolve(new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)))
    })
  })
}

// ----- Kept fingerprints: "<episode>.print" is the whole episode, "<episode>.start.print" its first ten minutes -----

const printFile = (store, id, whole) => path.join(store, `${String(id).replace(/[^\w]/g, '_')}${whole ? '' : '.start'}.print`)
function loadPrint(store, id, { wholeOnly = false } = {}) {
  for (const whole of wholeOnly ? [true] : [true, false]) {
    try {
      const b = fs.readFileSync(printFile(store, id, whole))
      if (b.length >= 2) return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1)))
    } catch { /* not kept */ }
  }
  return null
}
function savePrint(store, id, print, whole) {
  if (!print.length) return print
  try {
    fs.mkdirSync(store, { recursive: true })
    const file = printFile(store, id, whole)
    fs.writeFileSync(file + '.tmp', Buffer.from(print.buffer, print.byteOffset, print.byteLength))
    fs.renameSync(file + '.tmp', file)
  } catch { /* kept next time */ }
  return print
}

// In-place radix-2 FFT on re/im arrays of length SIZE.
const bitrev = new Uint32Array(SIZE)
for (let i = 0, bits = Math.log2(SIZE); i < SIZE; i++) {
  let r = 0
  for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
  bitrev[i] = r
}
const cos = new Float64Array(SIZE / 2)
const sin = new Float64Array(SIZE / 2)
for (let i = 0; i < SIZE / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / SIZE); sin[i] = -Math.sin((2 * Math.PI * i) / SIZE) }
function fft(re, im) {
  for (let i = 0; i < SIZE; i++) {
    const j = bitrev[i]
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t }
  }
  for (let len = 2; len <= SIZE; len <<= 1) {
    const half = len >> 1
    const stride = SIZE / len
    for (let i = 0; i < SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * stride]
        const wi = sin[k * stride]
        const a = i + k
        const b = a + half
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
      }
    }
  }
}

// Band edges (log-spaced, 300 Hz to 2 kHz, where music and voices are clearest) as FFT bins.
const edges = []
for (let b = 0; b <= BANDS; b++) edges.push(Math.round((300 * Math.pow(2000 / 300, b / BANDS) * SIZE) / RATE))
const hann = new Float64Array(SIZE)
for (let i = 0; i < SIZE; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1))

function fingerprint(samples) {
  const frames = Math.max(0, Math.floor((samples.length - SIZE) / HOP))
  const out = new Uint16Array(frames)
  const re = new Float64Array(SIZE)
  const im = new Float64Array(SIZE)
  let prev = new Float64Array(BANDS)
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < SIZE; i++) { re[i] = samples[f * HOP + i] * hann[i]; im[i] = 0 }
    fft(re, im)
    const energy = new Float64Array(BANDS)
    for (let b = 0; b < BANDS; b++) {
      let e = 0
      for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k]
      energy[b] = e
    }
    let bits = 0
    for (let b = 0; b < BANDS - 1; b++) {
      const d = (energy[b] - energy[b + 1]) - (prev[b] - prev[b + 1])
      if (d > 0) bits |= 1 << b
    }
    out[f] = bits
    prev = energy
  }
  return out
}

const pop = (x) => { x -= (x >> 1) & 0x5555; x = (x & 0x3333) + ((x >> 2) & 0x3333); x = (x + (x >> 4)) & 0x0f0f; return (x + (x >> 8)) & 0x1f }

// Every stretch of `a` (≥ minSeconds) that also appears somewhere in `b`, as [start, end] seconds of `a`.
function sharedStretches(a, b, minSeconds, { bits = 3, gaps = 6 } = {}) {
  const where = new Map()
  for (let j = 0; j < b.length; j++) {
    if (!b[j]) continue
    let list = where.get(b[j])
    if (!list) where.set(b[j], (list = []))
    if (list.length < 60) list.push(j)
  }
  const found = []
  let i = 0
  while (i < a.length) {
    const candidates = where.get(a[i]) || []
    let bestLen = 0
    for (const j of candidates) {
      let len = 0
      let misses = 0
      while (i + len < a.length && j + len < b.length) {
        if (pop(a[i + len] ^ b[j + len]) <= bits) misses = 0
        else if (++misses > gaps) break
        len++
      }
      bestLen = Math.max(bestLen, len - misses)
    }
    if (bestLen * STEP >= minSeconds) {
      found.push([i * STEP, (i + bestLen) * STEP])
      i += bestLen
    } else i++
  }
  return found
}

// Intros are matched a little loosely (the same music, sometimes with sound effects over it); recaps strictly.
const LOOSE = { bits: 4, gaps: 12 }

// self / file: the episode being watched (when stream is true, file is Kotatsu's link to the video it's streaming).
// others / previous: { id, file } of neighbouring episodes; file is null when only the kept fingerprint is left.
async function listen({ ffmpeg, store, self, file, stream, others, previous }) {
  const fa = fingerprint(await decode(ffmpeg, file, 0, WINDOW, stream ? 6 : 0))
  if (fa.length * STEP < 60) throw new Error("couldn't read its sound") // not kept as "no intro": tried again next time
  savePrint(store, self, fa, false)
  // Compared with up to three neighbouring episodes. The intro is the music that's in every episode, so it's the
  // stretch shared with the most of them; a replayed scene (an episode picking up where the last one ended) is only
  // shared with one. With a single neighbour, the longest shared stretch is used. Only their first ten minutes count:
  // an episode's ending has the next one's preview, scenes that would look like they're shared.
  const candidates = []
  const neighbours = []
  for (const other of others) {
    if (neighbours.length >= 3) break
    const kept = loadPrint(store, other.id)
    const print = kept || (other.file ? savePrint(store, other.id, fingerprint(await decode(ffmpeg, other.file, 0, WINDOW)), false) : null)
    if (!print?.length) continue
    const fb = print.subarray(0, FRAMES)
    neighbours.push(fb)
    for (const [s, e] of sharedStretches(fa, fb, 10, LOOSE)) if (e - s <= 180) candidates.push({ aStart: s, aEnd: e })
  }
  let intro = null
  let bestScore = 0
  for (const c of candidates) {
    const sharedWith = neighbours.filter((fb) => sharedStretches(fa.subarray(Math.floor(c.aStart / STEP), Math.ceil(c.aEnd / STEP)), fb, 8, LOOSE).length).length
    const score = sharedWith * 1000 + (c.aEnd - c.aStart)
    if (score > bestScore) { bestScore = score; intro = c }
  }
  // Seen with only one of two or more neighbours: not trusted (it's more likely a replayed scene than an intro).
  if (intro && neighbours.length >= 2 && bestScore < 2000) intro = null
  const parts = []
  if (!intro) return parts // without the intro found, a recap can't be told apart from it
  // An intro is 10 seconds to 3 minutes long (longer shared stretches were left out above).
  parts.push({ type: 'op', start: intro.aStart, end: intro.aEnd, detected: true })
  // Recap: in the first few minutes (before or just after the intro; shows do both), whatever also plays in the
  // previous episode (all of it: a recap can replay any scene). The intro itself is left out, since it's in every episode.
  if (previous) {
    const prev = loadPrint(store, previous.id, { wholeOnly: true })
      || (previous.file ? savePrint(store, previous.id, fingerprint(await decode(ffmpeg, previous.file, 0, 0)), true) : loadPrint(store, previous.id))
    if (prev?.length) {
      const limit = Math.floor(Math.min(fa.length * STEP, intro.aEnd + 240) / STEP)
      const stretches = sharedStretches(fa.subarray(0, limit), prev, 6).filter(([s, e]) => e <= intro.aStart + 1 || s >= intro.aEnd - 1)
      // The recap is one block: the stretches that sit together (gaps under 10 s) from the first one found.
      if (stretches.length) {
        let [start, end] = stretches[0]
        for (const [s, e] of stretches.slice(1)) if (s - end < 10) end = e
        if (end - start >= 8) parts.push({ type: 'recap', start: start < 6 ? 0 : start, end, detected: true })
      }
    }
  }
  return parts
}

// Before an episode goes to the Recycle Bin: its whole fingerprint is kept.
async function remember({ ffmpeg, store, self, file }) {
  if (!loadPrint(store, self, { wholeOnly: true })) savePrint(store, self, fingerprint(await decode(ffmpeg, file, 0, 0)), true)
  return []
}

const task = workerData.task === 'remember' ? remember : listen
task(workerData).then((parts) => parentPort.postMessage({ parts }), (error) => parentPort.postMessage({ error: error.message }))
