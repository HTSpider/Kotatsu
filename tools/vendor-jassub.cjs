// Puts JASSUB (styled .ass subtitles drawn the way fansubs made them: fonts, colours, signs, karaoke) where the pages
// can load it: renderer/vendor/jassub. Its files import other packages by name, which pages can't, so each is bundled
// into one file with esbuild, keeping JASSUB's own layout (it finds its worker, WebAssembly and default font beside
// itself). Kept out of git; runs after every `npm install` (package.json "postinstall"), and build-node.mjs copies it.
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const from = path.join(root, 'node_modules', 'jassub', 'dist')
const to = path.join(root, 'renderer', 'vendor', 'jassub')
if (!fs.existsSync(from)) { console.log('jassub not installed: styled subtitles fall back to plain lines'); process.exit(0) }
const esbuild = require('esbuild')

fs.rmSync(to, { recursive: true, force: true })
fs.mkdirSync(path.join(to, 'worker'), { recursive: true })
fs.mkdirSync(path.join(to, 'wasm'), { recursive: true })
const bundle = (entry, out) => esbuild.buildSync({ entryPoints: [path.join(from, entry)], outfile: path.join(to, out), bundle: true,
  format: 'esm', platform: 'browser', target: 'chrome110', minify: true, logLevel: 'error' })
bundle('jassub.js', 'jassub.js')
bundle(path.join('worker', 'worker.js'), path.join('worker', 'worker.js'))
for (const name of fs.readdirSync(path.join(from, 'wasm')).filter((n) => /\.(js|wasm)$/.test(n))) fs.copyFileSync(path.join(from, 'wasm', name), path.join(to, 'wasm', name))
fs.copyFileSync(path.join(from, 'default.woff2'), path.join(to, 'default.woff2'))
console.log('jassub ready for the player')
