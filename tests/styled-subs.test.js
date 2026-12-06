// Styled subtitles (server/player.js): .ass tracks kept as they are, parts from several starts put together, and the
// fonts packed in the video.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { scratch } from './helpers.js'

const player = await import('../server/player.js')
const FFMPEG = (await import('ffmpeg-static')).default

const HEAD = `[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sign,Arial,22,&H0000FFFF,&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,2,0,8,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
const line = (s, text) => `Dialogue: 0,0:00:${String(s).padStart(2, '0')}.00,0:00:${String(s + 2).padStart(2, '0')}.00,Sign,,0,0,0,,${text}`

test('parts from two starts become one track, each line once, header kept', () => {
  const merged = player.mergeAss([HEAD + [line(1, 'a'), line(5, 'b')].join('\r\n'), HEAD + [line(5, 'b'), line(9, '{\\pos(320,40)}c')].join('\n')])
  assert.match(merged, /PlayResX: 640/)
  assert.match(merged, /Style: Sign/)
  assert.equal(merged.match(/^Dialogue:/gm).length, 3)
  assert.ok(merged.includes('{\\pos(320,40)}c'))
  assert.ok(!merged.includes('\r'))
})

test('nothing usable gives null', () => {
  assert.equal(player.mergeAss([]), null)
  assert.equal(player.mergeAss(['not a subtitle file']), null)
})

test('a file\'s styled track and its packed fonts are read', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'styled-'))
  const ass = path.join(dir, 'in.ass')
  fs.writeFileSync(ass, HEAD + [line(1, 'Hello'), line(3, 'SIGN')].join('\n') + '\n')
  const font = path.join(dir, 'Test.ttf')
  fs.writeFileSync(font, Buffer.alloc(64, 1)) // any bytes: only the attachment is checked
  const mkv = path.join(dir, 'in.mkv')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:d=5', '-i', ass, '-attach', font, '-metadata:s:t', 'mimetype=font/ttf',
    '-map', '0:v', '-map', '1:s', '-c:v', 'mpeg4', '-c:s', 'ass', mkv], { windowsHide: true })
  const whole = await player.styledWhole('t1', mkv, 0)
  assert.match(whole, /PlayResY: 360/)
  assert.equal(whole.match(/^Dialogue:/gm).length, 2)
  const names = await player.fonts('t1', mkv)
  assert.deepEqual(names, ['font0.ttf'])
  assert.ok(player.fontFile('t1', 'font0.ttf'))
  assert.equal(player.fontFile('t1', '../font0.ttf'), null)
  assert.deepEqual(await player.fonts('t2', { url: 'https://example.com/a.m3u8' }), [])
})

test('while streaming, the styled lines reached so far are kept, from a start partway in too', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'stream-'))
  const ass = path.join(dir, 'in.ass')
  fs.writeFileSync(ass, HEAD + [line(1, 'early'), line(6, 'later')].join('\n') + '\n')
  const mkv = path.join(dir, 'in.mkv')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=10:d=10', '-i', ass, '-map', '0:v', '-map', '1:s',
    '-c:v', 'mpeg4', '-g', '10', '-c:s', 'ass', mkv], { windowsHide: true })
  const info = await player.probe(mkv)
  assert.equal(info.subs[0].codec, 'ass')
  const { child } = player.stream('s1', mkv, info, { start: 4, audio: 0, can: {} })
  child.stdout.resume()
  await new Promise((resolve) => child.on('close', resolve))
  const so = player.styledSoFar('s1', 0)
  assert.match(so, /PlayResX: 640/)
  assert.ok(so.includes('0:00:06.00,0:00:08.00,Sign,,0,0,0,,later'), so) // at its real time
  assert.ok(player.subtitlesSoFar('s1', 0).every((c) => !/Dialogue/.test(c.text))) // the plain lines are kept apart, as before
  player.stop('s1', true)
})

test('a font named with a folder path is still saved inside Kotatsu\'s own folder', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'evil-'))
  const font = path.join(dir, 'x.ttf')
  fs.writeFileSync(font, Buffer.alloc(64, 2))
  const mkv = path.join(dir, 'in.mkv')
  const escape = path.join(dir, 'escaped.ttf')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:d=1', '-attach', font, '-metadata:s:t', 'mimetype=font/ttf',
    '-metadata:s:t', `filename=${escape}`, '-map', '0:v', '-c:v', 'mpeg4', mkv], { windowsHide: true })
  assert.deepEqual(await player.fonts('t3', mkv), ['font0.ttf'])
  assert.ok(!fs.existsSync(escape))
})
