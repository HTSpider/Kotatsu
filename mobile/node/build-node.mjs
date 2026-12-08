// Bundles Kotatsu's server for the phone (Node 18 inside the app), and copies the pages next to it, into the app's
// assets: android/app/src/main/assets/kotatsu/{server,renderer}. The app copies them out on first start (and after an
// update, by the stamp).
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
// KOTATSU_SOURCE: build from another copy of Kotatsu's code (for example a clean checkout of a release) instead of
// this folder's, which may have unfinished changes in it.
const root = process.env.KOTATSU_SOURCE ? path.resolve(process.env.KOTATSU_SOURCE) : path.join(here, '..', '..')
const out = path.join(here, '..', 'android', 'app', 'src', 'main', 'assets', 'kotatsu')
const stub = (name) => path.join(here, 'stubs', name)
const PUBLIC = process.env.KOTATSU_PUBLIC === '1'

fs.rmSync(out, { recursive: true, force: true })
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  logLevel: 'warning',
  // Some packages are CommonJS and ask for Node's own modules with require().
  banner: { js: "import { createRequire as __kotatsuRequire } from 'node:module'; const require = __kotatsuRequire(import.meta.url);" },
  alias: {
    electron: path.join(here, 'electron-shim.mjs'),
    'ffmpeg-static': stub('ffmpeg-static.cjs'),
    'ffprobe-static': stub('ffprobe-static.cjs'),
    'webrtc-polyfill': stub('webrtc-polyfill.mjs'), // no WebRTC on the phone; WebTorrent uses TCP
    '@anthropic-ai/sdk': stub('anthropic-sdk.mjs'), // the real SDK stops Node 18 from starting; Ask runs on the PC
  },
  // Native add-ons built for Windows can't run on a phone; the code around them carries on without them.
  external: ['utp-native', 'node-datachannel', 'bufferutil', 'utf-8-validate', 'fsevents', 'node:sqlite'],
  // A local add-on (private.js, kept out of the public code): included when this PC has it, since this copy only ever
  // goes to your own phone. KOTATSU_PUBLIC=1 leaves it out (the app for friends, attached to a release).
  plugins: [{
    name: 'source',
    setup(b) {
      if (!process.env.KOTATSU_SOURCE) return
      b.onResolve({ filter: /^\.\.\/\.\.\/server\// }, (args) => (args.resolveDir === here ? { path: path.join(root, args.path.slice(6)) } : undefined))
    },
  }, {
    name: 'private-if-here',
    setup(b) {
      b.onResolve({ filter: /private\.js$/ }, (args) => {
        const file = path.resolve(args.resolveDir, args.path)
        return fs.existsSync(file) && !PUBLIC ? { path: file } : { path: 'private', namespace: 'gone' }
      })
      b.onLoad({ filter: /.*/, namespace: 'gone' }, () => ({ contents: 'throw new Error("not here")', loader: 'js' }))
    },
  }],
}
await build({ ...common, entryPoints: { 'server/server': path.join(here, 'main.mjs') }, outdir: out, outExtension: { '.js': '.mjs' } })
await build({ ...common, entryPoints: { 'server/engine-worker': path.join(here, 'engine-worker.mjs') }, outdir: out, outExtension: { '.js': '.mjs' } })

// The phone's Node has no Unicode tables: a single \p{...} in a pattern stops the whole server from starting (it
// happened on 2026-11-14, and the app wouldn't open). Such a copy is never handed to a phone.
for (const name of ['server.mjs', 'engine-worker.mjs']) {
  const code = fs.readFileSync(path.join(out, 'server', name), 'utf8')
  const at = code.search(/\\[pP]\{/)
  if (at >= 0) {
    fs.rmSync(out, { recursive: true, force: true })
    throw new Error(`${name} uses \\p{...} in a pattern, which the phone's Node can't read: ${code.slice(Math.max(0, at - 80), at + 40).replace(/\s+/g, ' ')}`)
  }
}

// The pages, as on the PC.
const pages = path.join(out, 'renderer')
fs.mkdirSync(pages, { recursive: true })
for (const name of fs.readdirSync(path.join(root, 'renderer'))) {
  if (name.endsWith('.ico')) continue
  if (PUBLIC && (/^private/.test(name) || name === '_t')) continue // a copy for friends: no local add-on
  // (folders too: vendor/ holds JASSUB, for styled subtitles)
  fs.cpSync(path.join(root, 'renderer', name), path.join(pages, name), { recursive: true })
}

// The stamp: changes whenever anything above does, so the app knows to copy the new files out.
const hash = crypto.createHash('sha256')
const walk = (dir) => {
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name)
    if (fs.statSync(file).isDirectory()) walk(file)
    else hash.update(name).update(fs.readFileSync(file))
  }
}
walk(out)
fs.writeFileSync(path.join(out, 'stamp.txt'), hash.digest('hex').slice(0, 16))
// When it was built: the app (and a phone updating from the PC) runs whichever copy is newest.
fs.writeFileSync(path.join(out, 'built.txt'), String(Date.now()))
const size = (dir) => fs.readdirSync(dir).reduce((n, name) => { const f = path.join(dir, name); return n + (fs.statSync(f).isDirectory() ? size(f) : fs.statSync(f).size) }, 0)
console.log(`phone server built: ${(size(out) / 1048576).toFixed(1)} MB`)
