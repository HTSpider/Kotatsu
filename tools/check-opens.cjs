// Does Kotatsu open? Run before every release (`npm run installer` does it by itself, first on the code and then on the
// app it built): 0.2.28 went out unable to start. Starts a hidden, muted test copy, waits for the server, looks at
// Settings and Home, and fails unless both were drawn and it closed by itself.
//   node tools/check-opens.cjs                               the code in this folder
//   node tools/check-opens.cjs dist/win-unpacked/Kotatsu.exe  a built app
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const built = process.argv[2] && path.resolve(process.argv[2])
const exe = built || require('electron')
const pages = ['#/settings', '#/home']
const pictures = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-opens-'))
// A test copy keeps its data beside the code. In a built app that folder is only ever this check's, so it goes afterwards.
const leftover = built && path.join(path.dirname(built), 'resources', 'app', 'user-data-test')

const env = { ...process.env, KOTATSU_SHOTS: `${pictures}|${pages.join(',')}`, KOTATSU_MINER: 'http://127.0.0.1:9' }
delete env.ELECTRON_RUN_AS_NODE
delete env.KOTATSU_NO_WINDOW
const child = spawn(exe, built ? [] : [root], { env, windowsHide: true })
let out = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { out += d })
let late = false
const timer = setTimeout(() => {
  late = true
  try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }) } catch { child.kill() }
}, 60000)

child.on('error', (error) => { out += error.message })
child.on('close', (code) => {
  clearTimeout(timer)
  const drawn = Object.fromEntries([...out.matchAll(/KOTATSU_PAGE=(\[.*\])/g)].map((m) => JSON.parse(m[1])))
  const problems = []
  if (!/KOTATSU_PORT=\d+/.test(out)) problems.push('the server never started')
  for (const page of pages) if (!drawn[page]) problems.push(`${page} was not drawn`)
  if (late) problems.push('it was still going after 60 seconds')
  else if (code !== 0) problems.push(`it stopped with code ${code}`)
  fs.rmSync(pictures, { recursive: true, force: true })
  if (leftover) fs.rmSync(leftover, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  if (problems.length) {
    console.error(`Kotatsu does NOT open (${built || root}): ${problems.join('; ')}. Don't release this.\n\n${out.slice(-3000)}`)
    process.exit(1)
  }
  console.log(`Kotatsu opens (${built || root}).`)
})
