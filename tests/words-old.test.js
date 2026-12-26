// The clear-out of old counts when Kotatsu opens (server/words.js): a manga chapter's count and its text stay or go together.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { scratch } from './helpers.js'

const folder = path.join(scratch, 'words')
fs.mkdirSync(folder)
const put = (name, days) => { const file = path.join(folder, name); fs.writeFileSync(file, '{}'); const at = Date.now() / 1000 - days * 86400; fs.utimesSync(file, at, at) }
put('1-1.json', 10); put('1-1.text.json', 200) // a count used lately, with text from long ago
put('1-83.5.json', 200); put('1-83.5.text.json', 10)
put('2-1.json', 200); put('2-1.text.json', 200)
put('3-1.json', 200); put('3-2.json', 10) // episodes
await import('../server/words.js')

test('a count used lately keeps its text; both go once neither has been used for six months', () => {
  assert.deepEqual(fs.readdirSync(folder).sort(), ['1-1.json', '1-1.text.json', '1-83.5.json', '1-83.5.text.json', '3-2.json'])
})
