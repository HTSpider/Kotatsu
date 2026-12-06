// Fetches the prebuilt Node.js for Android (from nodejs-mobile, Node 18) into android/app/libnode, once.
// It's ~180 MB of binaries, so it's kept out of git; build-apk.cmd runs this when it's missing.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const VERSION = '18.20.4'
const target = path.join(__dirname, '..', 'android', 'app', 'libnode')
const ABIS = ['arm64-v8a', 'x86_64'] // phones, and the emulator for testing
if (ABIS.every((abi) => fs.existsSync(path.join(target, 'bin', abi, 'libnode.so'))) && fs.existsSync(path.join(target, 'include', 'node', 'node.h'))) {
  console.log('libnode already there')
  process.exit(0)
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-libnode-'))
try {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npm, ['pack', `nodejs-mobile-react-native@${VERSION}`, '--silent'], { cwd: work, stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' })
  const tgz = fs.readdirSync(work).find((n) => n.endsWith('.tgz'))
  execFileSync('tar', ['xzf', tgz, 'package/android/libnode'], { cwd: work, stdio: 'inherit' })
  const from = path.join(work, 'package', 'android', 'libnode')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.join(target, 'bin'), { recursive: true })
  fs.cpSync(path.join(from, 'include'), path.join(target, 'include'), { recursive: true })
  for (const abi of ABIS) fs.cpSync(path.join(from, 'bin', abi), path.join(target, 'bin', abi), { recursive: true })
  console.log(`libnode ${VERSION} ready`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
