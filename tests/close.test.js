// Closing a video while ffmpeg is still going: Windows keeps ffmpeg's files locked for a moment, which must never stop
// the close (the torrent would carry on downloading), and the files must still go.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { scratch } from './helpers.js'
const player = await import('../server/player.js')

test('stopping a playing video never fails, and its temporary files go', async () => {
  const video = path.join(scratch, 'video.mkv')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', video], { windowsHide: true })
  const info = { video: { codec: 'h264' }, audio: [], subs: [] }
  const { child, firstVideoTime } = player.stream('job', video, info, { start: 0, audio: 0, can: {} })
  assert.equal(await firstVideoTime(), 0)
  assert.equal(child.exitCode, null) // still going: nobody reads what it sends
  const folder = path.join(scratch, 'subs-temp')
  assert.equal(fs.readdirSync(folder).length, 1)
  assert.doesNotThrow(() => player.stop('job', true))
  for (let i = 0; i < 50 && fs.readdirSync(folder).length; i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(fs.readdirSync(folder), [])
})
