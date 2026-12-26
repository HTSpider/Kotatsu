// What counts as full screen for work that waits (server/fullscreen.js), with a made-up answer from Windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { watchScreen, videoIs } from '../server/fullscreen.js'

function windows() {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => child.emit('exit') })
  return { child, say: (text) => child.stdout.emit('data', Buffer.from(text)), screen: watchScreen(() => child) }
}

test('a game or a video elsewhere waits; reading manga full screen in Kotatsu does not, unless a video plays here', { timeout: 5000 }, async () => {
  const { say, screen } = windows()
  say('0\r\n')
  assert.equal(await screen.full(), false)
  say('0\r\n1\r\n')
  assert.equal(await screen.full(), true)
  say('2\r\n')
  assert.equal(await screen.full(), false)
  videoIs(false)
  assert.equal(await screen.full(), true)
  videoIs(true) // paused
  assert.equal(await screen.full(), false)
  screen.stop()
  await assert.rejects(screen.full())
})

test("Windows can't be asked: it fails rather than guesses", { timeout: 5000 }, async () => {
  const { child, screen } = windows()
  child.emit('error', new Error('no PowerShell'))
  await assert.rejects(screen.full())
})
