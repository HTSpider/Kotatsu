// Someone who already has Kotatsu: a settings file from before Settings › Japanese words leaves it off, and stays as it was.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { scratch } from './helpers.js'

const file = path.join(scratch, 'settings.json')
const before = { quality: '720', englishTitles: true, jimakuKey: 'made up' }
fs.writeFileSync(file, JSON.stringify(before))
const { settings, saveSettings } = await import('../server/store.js')
const words = await import('../server/words.js')

test('a settings file from before the switch: off, until it is switched on, and nothing else in it changes', () => {
  assert.equal(words.on(), false)
  settings.japaneseWords = true
  assert.equal(words.on(), true)
  saveSettings()
  const { quality, englishTitles, jimakuKey, japaneseWords } = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual({ quality, englishTitles, jimakuKey }, before)
  assert.equal(japaneseWords, true)
})
