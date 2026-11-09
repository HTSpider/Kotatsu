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

export async function probe(input) {
  const out = await runProbe(['-v', 'error', '-probesize', '2000000', '-analyzeduration', '2000000', '-show_chapters', '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,profile,pix_fmt,channels,color_transfer:stream_tags=language,title:stream_disposition=default,forced',
    '-of', 'json', input])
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
  const args = ['-v', 'error', '-nostdin', '-y', '-noaccurate_seek', '-copyts', ...seek, '-i', input, '-map', '0:v:0']
  if (audioTrack) {
    args.push('-map', `0:a:${audioTrack.n}`)
    args.push(...(audioTrack.codec === 'aac' && audioTrack.channels <= 2 ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']))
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

export function stop(key, forget = false) {
  const entry = running.get(key)
  if (!entry) return
  if (entry.child && entry.child.exitCode === null) entry.child.kill('SIGKILL')
  entry.child = null
  if (forget) {
    for (const { file } of entry.files) fs.rmSync(file, { force: true })
    running.delete(key)
    complete.delete(key)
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
  for (const part of entry.files.filter((f) => f.n === n)) {
    try {
      cues.push(...parseSrt(fs.readFileSync(part.file, 'utf8')))
    } catch { /* not written yet */ }
  }
  return merge(cues)
}
