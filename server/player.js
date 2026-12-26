// Turns any video file into something the built-in player can show, and pulls out its subtitles.
// Video is copied as it is when the player can show it (H.264 always, HEVC/AV1 when the PC can), else converted.
// Audio is converted to AAC unless it already is. Seeking starts ffmpeg again from the new spot.
import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import { app } from 'electron'
import path from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

// Inside a packaged app the binaries sit outside the archive.
const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked')
const FFPROBE = ffprobeStatic.path.replace('app.asar', 'app.asar.unpacked')
const STYLED = new Set(['ass', 'ssa'])
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'])
// Each copy of Kotatsu has its own (inside its user-data), so a second copy starting never trips over the first.
const SUB_FOLDER = path.join(app.getPath('userData'), 'subs-temp')
try {
  fs.rmSync(SUB_FOLDER, { recursive: true, force: true })
} catch { /* something still has a file open; leftovers are harmless */ }
fs.mkdirSync(SUB_FOLDER, { recursive: true })

function runProbe(args, timeout = 180000) {
  return new Promise((resolve, reject) => {
    execFile(FFPROBE, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

// What ffmpeg reads: a file or local address, or a video from a web address ({ url, headers, hls }) with the headers its
// server wants (a Referer, say). HLS playlists may name their pieces with any extension.
function inputArgs(input) {
  if (typeof input === 'string') return ['-i', input]
  const headers = Object.entries(input.headers || {}).map(([k, v]) => `${k}: ${v}
`).join('')
  return [...(headers ? ['-headers', headers] : []), ...(input.hls ? ['-allowed_extensions', 'ALL'] : []), '-i', input.url]
}

export async function probe(input) {
  const out = await runProbe(['-v', 'error', '-probesize', '2000000', '-analyzeduration', '2000000', '-show_chapters', '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,profile,pix_fmt,channels,color_transfer:stream_tags=language,title:stream_disposition=default,forced',
    '-of', 'json', ...inputArgs(input)])
  const data = JSON.parse(out)
  const streams = data.streams || []
  const video = streams.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg' && s.codec_name !== 'png')
  const describe = (s, n) => ({
    n, // the stream's number among its own kind, for ffmpeg's 0:a:n / 0:s:n
    codec: s.codec_name,
    language: (s.tags?.language || '').toLowerCase(),
    title: s.tags?.title || '',
    channels: s.channels || 0,
    default: Boolean(s.disposition?.default),
    forced: Boolean(s.disposition?.forced),
  })
  const audio = streams.filter((s) => s.codec_type === 'audio').map(describe)
  const subs = streams.filter((s) => s.codec_type === 'subtitle').map(describe).filter((s) => TEXT_SUBS.has(s.codec))
  return {
    duration: Number(data.format?.duration || 0),
    video: video ? {
      codec: video.codec_name,
      tenBit: /10/.test(video.pix_fmt || ''),
      hdr: ['smpte2084', 'arib-std-b67'].includes(video.color_transfer),
    } : null,
    audio,
    subs,
    parts: chapterParts(data.chapters || []),
  }
}

// Chapter markers the release put in the file, when they're named: exact times for the opening, ending, recap and
// preview. ("Intro" is the opening only when there's no separate OP chapter; some releases call the cold open Intro.)
function chapterParts(chapters) {
  const list = chapters.map((c) => ({ title: String(c.tags?.title || '').trim(), start: Number(c.start_time), end: Number(c.end_time) }))
    .filter((c) => Number.isFinite(c.start) && c.end > c.start)
  const hasOP = list.some((c) => /^(op|opening)\b/i.test(c.title))
  const typeOf = (t) => (/^(op|opening)\b/i.test(t) ? 'op'
    : /^(ed|ending|outro|end credits|credits)\b/i.test(t) ? 'ed'
    : /^(recap|previously)/i.test(t) ? 'recap'
    : /^(preview|next time|next episode|next ep|yokoku)/i.test(t) ? 'preview'
    : /^intro$/i.test(t) && !hasOP ? 'op' : null)
  return list.map((c) => ({ type: typeOf(c.title), start: c.start, end: c.end, chapter: true })).filter((p) => p.type)
}

function videoArgs(info, can) {
  const codec = info.video?.codec
  if (codec === 'h264' && !info.video.tenBit) return ['-c:v', 'copy']
  if (codec === 'hevc' && can.hevc) return ['-c:v', 'copy', '-tag:v', 'hvc1']
  if (codec === 'av1' && can.av1) return ['-c:v', 'copy']
  if (codec === 'vp9' && can.vp9) return ['-c:v', 'copy']
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']
}

// The codecs of what stream() sends, in the form the player's MediaSource asks for.
export function outputCodecs(info, can) {
  const v = info.video || {}
  const copy = videoArgs(info, can).includes('copy')
  let video = 'avc1.640029'
  if (copy && v.codec === 'h264') video = 'avc1.640033'
  if (copy && v.codec === 'hevc') video = v.tenBit ? 'hvc1.2.4.L153.B0' : 'hvc1.1.6.L153.B0'
  if (copy && v.codec === 'av1') video = v.tenBit ? 'av01.0.08M.10' : 'av01.0.08M.08'
  return info.audio.length ? `${video}, mp4a.40.2` : video
}

const running = new Map() // one ffmpeg per job; seeking replaces it

// Starts ffmpeg from `start` seconds. Returns the process; its stdout is the video for the player.
// Subtitle tracks are written beside it as they're reached, for subtitlesSoFar() to read.
export function stream(key, input, info, { start, audio, can, onDisk = false }) {
  stop(key)
  const audioTrack = info.audio[audio] || info.audio[0]
  const run = `${key}-${Date.now()}`
  // -copyts keeps the movie's own times, so subtitle lines come out at their real time.
  // The MP4 still starts at zero, so a tiny second output notes the real time of the first video packet.
  // From the very start there's nothing to jump to; a jump would make ffmpeg read the end of the file first (slow on a torrent).
  const seek = start >= 1 ? ['-ss', String(start)] : []
  const args = ['-v', 'error', '-nostdin', '-y', '-noaccurate_seek', '-copyts', ...seek, ...inputArgs(input), '-map', '0:v:0']
  if (audioTrack) {
    args.push('-map', `0:a:${audioTrack.n}`)
    // HLS audio (AAC in ADTS frames) is re-encoded rather than copied: copied, the MP4's header is written before the
    // audio's setup is known, and the player can't read the feed at all ("stream parsing failed", 2026-11-27).
    const copyAudio = audioTrack.codec === 'aac' && audioTrack.channels <= 2 && !input?.hls
    args.push(...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']))
  }
  args.push(...videoArgs(info, can), '-sn', '-dn', '-map_chapters', '-1', '-map_metadata', '-1',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1')
  const firstFile = path.join(SUB_FOLDER, `${run}-first.txt`)
  args.push('-map', '0:v:0', '-c', 'copy', '-frames:v', '1', '-flush_packets', '1', '-f', 'framemd5', firstFile)
  const subFiles = []
  // Only Japanese and English lines are shown, and files on your PC have theirs read in one go instead.
  const wantedSubs = onDisk ? [] : info.subs.filter((s) => /^(jpn|ja|jp|eng|en|)$/.test(s.language) || /japan|english|日本語/i.test(s.title))
  for (const sub of wantedSubs) {
    const file = path.join(SUB_FOLDER, `${run}-${sub.n}.srt`)
    subFiles.push({ n: sub.n, file })
    args.push('-map', `0:s:${sub.n}`, '-c:s', 'srt', '-flush_packets', '1', '-f', 'srt', file)
    // Styled tracks (.ass, as fansubs make them) are also kept as they are, for the player to draw with their fonts,
    // colours and positions (signs, songs). ignore_readorder: otherwise a feed started mid-file writes nothing until the end.
    if (STYLED.has(sub.codec)) {
      const styled = path.join(SUB_FOLDER, `${run}-${sub.n}.ass`)
      subFiles.push({ n: sub.n, file: styled, styled: true })
      args.push('-map', `0:s:${sub.n}`, '-c:s', 'copy', '-flush_packets', '1', '-ignore_readorder', '1', '-f', 'ass', styled)
    }
  }
  const child = spawn(FFMPEG, args, { windowsHide: true })
  child.stderr.on('data', (d) => console.error('ffmpeg:', String(d).trim()))
  const entry = running.get(key) || { files: [] }
  entry.child = child
  entry.files.push(...subFiles, { n: null, file: firstFile })
  running.set(key, entry)
  return { child, firstVideoTime: () => firstVideoTime(firstFile, child) }
}

// Waits for ffmpeg to write the first video packet, and gives its real time in seconds.
async function firstVideoTime(file, child) {
  const until = Date.now() + 120000
  while (Date.now() < until && child.exitCode === null) {
    try {
      const text = fs.readFileSync(file, 'utf8')
      const tb = /#tb 0: (\d+)\/(\d+)/.exec(text)
      const line = text.split('\n').find((l) => /^0,/.test(l))
      if (tb && line) return (Number(line.split(',')[1]) * Number(tb[1])) / Number(tb[2])
    } catch { /* not written yet */ }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return null
}

// A short clip (picture and one audio track) cut exactly from `start`, for a line saved while Anki Card Miner is closed.
export function cutClip(input, start, length, audioN, out) {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-nostdin', '-y', '-ss', start.toFixed(3), ...inputArgs(input), '-t', length.toFixed(3), '-map', '0:v:0']
    if (audioN !== null) args.push('-map', `0:a:${audioN}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k')
    args.push('-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-sn', '-dn', '-map_chapters', '-1', out)
    execFile(FFMPEG, args, { timeout: 120000, windowsHide: true }, (error) => resolve(!error && fs.existsSync(out)))
  })
}

// One line's picture (a still at `at`) and its sound, for a word's card: { picture, audio } in base64, or null.
// The same size and sound as Anki Card Miner cuts itself. Given up on after 8 seconds.
export async function lineClip(input, { start, end, at }, audioN) {
  const folder = fs.mkdtempSync(path.join(SUB_FOLDER, 'line-'))
  const picture = path.join(folder, 'line.jpg')
  const sound = path.join(folder, 'line.mp3')
  const args = ['-v', 'error', '-nostdin', '-y', '-ss', start.toFixed(3), ...inputArgs(input),
    '-map', '0:v:0', '-ss', (at - start).toFixed(3), '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-pix_fmt', 'yuvj420p', '-q:v', '3', picture]
  if (audioN !== null) args.push('-map', `0:a:${audioN}`, '-t', (end - start).toFixed(3), '-vn', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', sound)
  try {
    const cut = await new Promise((resolve) => execFile(FFMPEG, args, { timeout: 8000, windowsHide: true }, (error) => resolve(!error)))
    if (!cut || !fs.existsSync(picture)) return null
    return {
      picture: fs.readFileSync(picture).toString('base64'),
      audio: fs.existsSync(sound) ? fs.readFileSync(sound).toString('base64') : null,
    }
  } finally {
    fs.rm(folder, { recursive: true, force: true, maxRetries: 10 }, () => {})
  }
}

// Part of a picture (box: left, top, right and bottom as fractions) as a JPEG in base64, or null. The same size as Anki
// Card Miner's own manga cards. The file has no ending, so ffmpeg goes by what's in it.
export async function cropPicture(picture, [l, t, r, b]) {
  const folder = fs.mkdtempSync(path.join(SUB_FOLDER, 'page-'))
  const out = path.join(folder, 'cut.jpg')
  try {
    fs.writeFileSync(path.join(folder, 'page'), picture)
    const args = ['-v', 'error', '-nostdin', '-y', '-i', path.join(folder, 'page'), '-frames:v', '1',
      '-vf', `crop=max(2\\,iw*${(r - l).toFixed(5)}):max(2\\,ih*${(b - t).toFixed(5)}):iw*${l.toFixed(5)}:ih*${t.toFixed(5)},scale=min(800\\,iw):min(800\\,ih):force_original_aspect_ratio=decrease`,
      '-pix_fmt', 'yuvj420p', '-q:v', '3', out]
    const cut = await new Promise((resolve) => execFile(FFMPEG, args, { timeout: 8000, windowsHide: true }, (error) => resolve(!error)))
    return cut && fs.existsSync(out) ? fs.readFileSync(out).toString('base64') : null
  } finally {
    fs.rm(folder, { recursive: true, force: true, maxRetries: 10 }, () => {})
  }
}

export function stop(key, forget = false) {
  const entry = running.get(key)
  if (!entry) return
  if (entry.child && entry.child.exitCode === null) entry.child.kill('SIGKILL')
  entry.child = null
  if (forget) {
    running.delete(key)
    complete.delete(key)
    removeWhenFree(entry.files.map((f) => f.file))
  }
}

// Windows keeps a stopped ffmpeg's files locked for a moment. Deleting them at once failed, and that error stopped the
// rest of closing a video: its torrent carried on downloading and its cache stayed (33 times, 2026-12-08 to 25). So
// they're tried again for up to 10 s, and never get in the way. Any still left go when Kotatsu next starts.
async function removeWhenFree(files) {
  for (let tries = 0; files.length && tries < 100; tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 100))
    files = files.filter((file) => {
      try {
        fs.rmSync(file, { force: true })
        return false
      } catch {
        return true
      }
    })
  }
}

// ----- Subtitles -----

function clock(text) {
  const [h, m, rest] = text.split(':')
  const [s, ms] = rest.split(/[,.]/)
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000
}

function clean(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/gi, '\n')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
}

// A subtitle file beside a video (.srt, .ass, .ssa, .vtt): ffmpeg turns any of them into SRT lines.
export function readSubtitleFile(file) {
  if (/\.srt$/i.test(file)) return Promise.resolve(parseSrt(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-v', 'error', '-i', file, '-f', 'srt', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024, timeout: 30000, windowsHide: true },
      (error, stdout) => resolve(error ? [] : parseSrt(String(stdout))))
  })
}

export function parseSrt(content, shift = 0) {
  const cues = []
  for (const block of content.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [a, b] = lines[at].split('-->').map((x) => x.trim().split(' ')[0])
    const text = clean(lines.slice(at + 1).join('\n'))
    // Typesetting from fansubs (drawn shapes) comes through as rows of numbers; leave it out.
    if (!text || /^m\s+-?\d/.test(text)) continue
    cues.push({ start: clock(a) + shift, end: clock(b) + shift, text })
  }
  return cues
}

function merge(cues) {
  const seen = new Map()
  for (const cue of cues) seen.set(`${cue.start.toFixed(2)}|${cue.text}`, cue)
  return [...seen.values()].sort((a, b) => a.start - b.start)
}

const complete = new Map() // key -> Map(track -> cues) for files that are on disk in full

// A finished file's subtitle tracks. The Japanese and English ones are all read in a single pass over the file.
export function wholeTrack(key, filePath, n, info) {
  if (!complete.has(key)) {
    const tracks = new Map()
    complete.set(key, tracks)
    const wanted = (info?.subs || []).filter((s) => /^(jpn|ja|jp|eng|en|)$/.test(s.language) || /japan|english|日本語/i.test(s.title)).map((s) => s.n)
    if (!wanted.includes(n)) wanted.push(n)
    const folder = fs.mkdtempSync(path.join(SUB_FOLDER, 'whole-'))
    const args = ['-v', 'error', '-nostdin', '-y', '-i', filePath]
    for (const t of wanted) args.push('-map', `0:s:${t}`, '-c:s', 'srt', '-f', 'srt', path.join(folder, `${t}.srt`))
    const pass = new Promise((resolve) => execFile(FFMPEG, args, { timeout: 300000, windowsHide: true }, () => resolve()))
    for (const t of wanted) {
      tracks.set(t, pass.then(() => {
        try {
          return parseSrt(fs.readFileSync(path.join(folder, `${t}.srt`), 'utf8'))
        } catch {
          return []
        }
      }))
    }
    pass.then(() => setTimeout(() => fs.rmSync(folder, { recursive: true, force: true }), 5000))
  }
  const tracks = complete.get(key)
  if (!tracks.has(n)) complete.delete(key)
  return tracks.get(n) || wholeTrack(key, filePath, n, info)
}

// While streaming, the lines ffmpeg has reached so far, at their real times.
export function subtitlesSoFar(key, n) {
  const entry = running.get(key)
  if (!entry) return []
  const cues = []
  for (const part of entry.files.filter((f) => f.n === n && !f.styled)) {
    try {
      cues.push(...parseSrt(fs.readFileSync(part.file, 'utf8')))
    } catch { /* not written yet */ }
  }
  return merge(cues)
}

// ----- Styled subtitles -----
// A styled track as one .ass file: the header (styles, video size) from the first part, then every line once. While
// streaming each start writes its own part, so they're put together.
export function mergeAss(texts) {
  let head = ''
  const lines = new Set()
  for (const text of texts) {
    const at = text.search(/^\[Events\]/m)
    if (at < 0) continue
    const events = text.slice(at).replace(/\r/g, '').split('\n')
    const format = events.find((l) => /^Format:/i.test(l))
    if (!head && format) head = text.slice(0, at).replace(/\r/g, '') + '[Events]\n' + format + '\n'
    for (const l of events) if (/^(Dialogue|Comment):/i.test(l)) lines.add(l)
  }
  return head ? head + [...lines].join('\n') + '\n' : null
}

// While streaming, the styled lines ffmpeg has reached so far.
export function styledSoFar(key, n) {
  const entry = running.get(key)
  if (!entry) return null
  const texts = []
  for (const part of entry.files.filter((f) => f.n === n && f.styled)) {
    try { texts.push(fs.readFileSync(part.file, 'utf8')) } catch { /* not written yet */ }
  }
  return mergeAss(texts)
}

// A finished file's styled track, read once.
const wholeStyled = new Map()
export function styledWhole(key, filePath, n) {
  const id = `${key}:${n}`
  if (!wholeStyled.has(id)) {
    wholeStyled.set(id, new Promise((resolve) => {
      execFile(FFMPEG, ['-v', 'error', '-nostdin', '-i', filePath, '-map', `0:s:${n}`, '-c:s', 'copy', '-f', 'ass', 'pipe:1'],
        { maxBuffer: 64 * 1024 * 1024, timeout: 120000, windowsHide: true }, (error, stdout) => resolve(error ? null : mergeAss([String(stdout)])))
    }))
  }
  return wholeStyled.get(id)
}

// The fonts packed inside the video (Matroska attachments: fansubs bring their own). They sit at the start of the file,
// so only that much is read, even from a torrent. Returns the font file names; fontFile() gives one's path.
// Each is saved under a name Kotatsu picks (font0.ttf...): the name stored in the video could hold a folder path, and
// ffmpeg would write there.
const FONT_FILE = /\.(ttf|otf|ttc|woff2?)$/i
const FONT_TYPE = /font|truetype|opentype/i
const fontJobs = new Map()
export function fonts(key, input) {
  if (typeof input !== 'string') return Promise.resolve([]) // web videos (HLS) have none
  if (!fontJobs.has(key)) {
    const folder = path.join(SUB_FOLDER, `fonts-${key}`)
    fs.mkdirSync(folder, { recursive: true })
    fontJobs.set(key, (async () => {
      let attachments = []
      try {
        const out = await runProbe(['-v', 'error', '-select_streams', 't', '-show_entries', 'stream_tags=filename,mimetype', '-of', 'json', input], 60000)
        attachments = JSON.parse(out).streams || []
      } catch { return [] }
      const args = ['-v', 'error', '-nostdin', '-y']
      const names = []
      attachments.forEach((a, i) => {
        const file = String(a.tags?.filename || '')
        if (!FONT_FILE.test(file) && !FONT_TYPE.test(a.tags?.mimetype || '')) return
        const name = `font${i}${(file.match(FONT_FILE)?.[0] || '.ttf').toLowerCase()}`
        names.push(name)
        args.push(`-dump_attachment:t:${i}`, path.join(folder, name))
      })
      if (!names.length || names.length > 200) return []
      // ffmpeg writes the attachments as it opens the file, then stops (no output asked for).
      await new Promise((resolve) => execFile(FFMPEG, [...args, '-i', input], { timeout: 90000, windowsHide: true }, () => resolve()))
      return names.filter((n) => fs.existsSync(path.join(folder, n)))
    })())
  }
  return fontJobs.get(key)
}
export function fontFile(key, name) {
  if (!FONT_FILE.test(name) || name !== path.basename(name)) return null
  const file = path.join(SUB_FOLDER, `fonts-${key}`, name)
  return fs.existsSync(file) ? file : null
}
