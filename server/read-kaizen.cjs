// Reads the Supabase project Kaizen syncs through (its address and publishable key), from a copy of Kaizen's
// database, and prints them as JSON. Kotatsu uses the same project for its own cloud mailbox, in a vault of its own.
// Runs as its own little process (see cloud.js), like read-seanime.cjs.
const { DatabaseSync } = require('node:sqlite')

const db = new DatabaseSync(process.argv[2], { readOnly: true })
try {
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || null
  process.stdout.write(JSON.stringify({ url: get('sync_url'), anon: get('sync_anon') }))
} finally {
  db.close()
}
