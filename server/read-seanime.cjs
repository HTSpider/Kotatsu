// Reads Seanime's matched files and AniList login from a copy of its database, and prints them as JSON.
// Runs as its own little process (see anime.js), so the main app never loads SQLite next to the torrent engine.
const { DatabaseSync } = require('node:sqlite')

const db = new DatabaseSync(process.argv[2], { readOnly: true })
try {
  const row = db.prepare('SELECT value FROM local_files ORDER BY id DESC LIMIT 1').get()
  const files = row ? JSON.parse(Buffer.from(row.value).toString('utf8')) : []
  const account = db.prepare('SELECT token FROM accounts LIMIT 1').get()
  process.stdout.write(JSON.stringify({ files, token: account ? account.token : null }))
} finally {
  db.close()
}
