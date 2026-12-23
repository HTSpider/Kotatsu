// The main screen switch (main-display.js), with Electron and the PowerShell helper faked: no real screen is touched.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const main = { id: 1, displayFrequency: 144, bounds: { x: 0, y: 0 } }
const tv = { id: 2, displayFrequency: 60, bounds: { x: 1920, y: 0 } }
let primary = main
const switched = []
mock.module('electron', { namedExports: { screen: {
  dipToScreenPoint: (p) => p, getDisplayMatching: () => tv, getPrimaryDisplay: () => primary,
} } })
mock.module('node:child_process', { namedExports: { execFile: (exe, args, options, done) => {
  const [mode, name] = args.slice(5)
  if (mode === 'list') return done(null, 'A|0|0|1920|1080|144|1\nB|1920|0|1920|1080|60|0', '')
  const before = primary === main ? 'A' : 'B'
  switched.push(name)
  primary = name === 'A' ? main : tv
  done(null, before, '')
} } })
const display = await import('../main-display.js')

test('the main screen only changes while the setting is on, and comes back when it is switched off', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-display-'))
  let on = false
  const win = { on() {}, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getBounds: () => ({}) }
  display.setUp(win, { here: '.', userData, isAllowed: () => on })

  display.setWatching(true)
  await display.update()
  assert.deepEqual(switched, [])

  on = true
  await display.update()
  assert.deepEqual(switched, ['B'])

  on = false
  await display.update()
  assert.deepEqual(switched, ['B', 'A'])
  fs.rmSync(userData, { recursive: true, force: true })
})
