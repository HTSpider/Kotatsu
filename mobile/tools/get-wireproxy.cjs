// Builds wireproxy (the WireGuard client the local add-on's VPN uses, as on the PC) for phones, into the app's native
// libraries as libwireproxy.so, once. Android lets an app run programs from its own native-library folder, so the phone
// starts it like the PC starts wireproxy.exe (server/private-vpn.js). Kept out of git; build-apk.cmd runs this.
// It's built here from source, for Android, because the release's Linux build can't run on a phone: on start its
// WireGuard opens a netlink route socket to follow network changes, Android 11+ refuses apps that ("permission denied",
// 2026-12-02, on the user's phone), and only an Android build (GOOS=android) leaves that out.
// v1.0.7 from github.com/windtf/wireproxy (newer ones also lock themselves into Linux's Landlock sandbox). Go is fetched
// into mobile/.tools (kept out of git) the first time. Both downloads must match the checksums below or nothing is kept;
// Go checks the libraries against go.sum itself. android/app/wireproxy-version.txt says which build is there.
const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const GO_URL = 'https://go.dev/dl/go1.27.4.windows-amd64.zip'
const GO_SHA256 = '178ab98950ac69ab25069307dc6ade79f3816e414cce95b4da166a115cde1e7e'
const SRC_URL = 'https://github.com/windtf/wireproxy/archive/refs/tags/v1.0.7.tar.gz'
const SRC_SHA256 = 'eeaccd699de7583276c669e06f0d37e02109adcd72be8e5f1d9265b59263bc77'
const BUILD = `android-${SRC_SHA256}`

const mobile = path.join(__dirname, '..')
const tools = path.join(mobile, '.tools')
const go = path.join(tools, 'go', 'bin', process.platform === 'win32' ? 'go.exe' : 'go')
const target = path.join(mobile, 'android', 'app', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libwireproxy.so')
const stamp = path.join(mobile, 'android', 'app', 'wireproxy-version.txt')
if (fs.existsSync(target) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === BUILD) {
  console.log('wireproxy already there')
  process.exit(0)
}

async function download(url, sha256, file) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`)
  const data = Buffer.from(await res.arrayBuffer())
  const got = crypto.createHash('sha256').update(data).digest('hex')
  if (got !== sha256) throw new Error(`${url} doesn't match its checksum (got ${got})`)
  fs.writeFileSync(file, data)
}

;(async () => {
  fs.mkdirSync(tools, { recursive: true })
  if (process.platform !== 'win32') throw new Error('get-wireproxy.cjs fetches the Windows Go; install Go and change GO_URL')
  if (!fs.existsSync(go)) {
    console.log('fetching Go (79 MB, once)')
    const zip = path.join(tools, 'go.zip')
    await download(GO_URL, GO_SHA256, zip)
    execFileSync('tar', ['-xf', 'go.zip'], { cwd: tools, stdio: 'inherit' })
    fs.rmSync(zip)
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-wireproxy-'))
  try {
    await download(SRC_URL, SRC_SHA256, path.join(work, 'src.tar.gz'))
    execFileSync('tar', ['xzf', 'src.tar.gz'], { cwd: work, stdio: 'inherit' })
    const src = path.join(work, 'wireproxy-1.0.7')
    execFileSync(go, ['build', '-trimpath', '-ldflags', '-s -w -X main.version=1.0.7', '-o', 'wireproxy', './cmd/wireproxy'], {
      cwd: src,
      stdio: 'inherit',
      env: { ...process.env, GOOS: 'android', GOARCH: 'arm64', CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOFLAGS: '-mod=readonly',
        GOPATH: path.join(tools, 'gopath'), GOCACHE: path.join(tools, 'gocache') },
    })
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(src, 'wireproxy'), target)
    fs.writeFileSync(stamp, BUILD)
    console.log('wireproxy 1.0.7 (Android build) ready')
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
})().catch((e) => { console.error(e.message); process.exit(1) })
