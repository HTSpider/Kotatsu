// Makes app\Kotatsu.exe: a real app with Kotatsu's name and icon that you can pin.
// It still runs the code in this folder, so changes to the code show up without running this again.
// Run again only after updating Electron:  npm run make-app
const { app, BrowserWindow, nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

process.noAsar = true // treat Electron's .asar archives as plain files while copying

const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, 'app')
const ICON_PNG = path.join(ROOT, 'renderer', 'icon.png')
const ICON_ICO = path.join(ROOT, 'renderer', 'app-icon.ico') // a new name whenever the icon changes, so Windows' icon cache can't show the old one

// The logo from the side bar: a little kotatsu (table, blanket and a bowl of ramen on top), on Kotatsu purple.
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7C6CF2"/><stop offset="1" stop-color="#4A3BC4"/></linearGradient></defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#g)"/>
  <g transform="translate(32 32) scale(6)">
    <g transform="translate(16 10.6) scale(1.4) translate(-16 -10.4)"><path d="M13.4 4.9c0-.7.7-.7.7-1.4M16.2 4.6c0-.7.7-.7.7-1.4" fill="none" stroke="#FFC48A" stroke-width="1.2" stroke-linecap="round"/>
    <path d="M18.6 6.4l5.6-4.6M19.8 6.6l5-4.2" stroke="#E9B98A" stroke-width="1.1" stroke-linecap="round"/>
    <path d="M11.8 6.7c.55-.6 1.1-.6 1.65 0s1.1.6 1.65 0" fill="none" stroke="#FFE08A" stroke-width="1.1" stroke-linecap="round"/>
    <circle cx="17.4" cy="6.2" r="1.7" fill="#fff"/><path d="M17.4 6.2c.4 0 .5-.5.1-.6-.6-.1-1 .5-.7 1 .4.6 1.4.5 1.6-.3" fill="none" stroke="#FF6FA0" stroke-width=".7" stroke-linecap="round"/>
    <path d="M10.4 7h11.2c0 2-1.7 3.4-3.6 3.4h-4c-1.9 0-3.6-1.4-3.6-3.4z" fill="#E8584A" stroke="#fff" stroke-width=".8" stroke-linejoin="round"/></g>
    <path d="M6 13h20l1.6 9.2c-1.55.9-3.1.9-4.64 0s-3.1-.9-4.64 0-3.1.9-4.64 0-3.1-.9-4.64 0-3.1.9-4.64 0z" fill="rgba(255,255,255,.22)" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M9.5 17.6h13" stroke="rgba(255,255,255,.55)" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="2.2 2"/>
    <path d="M4 11.6h24" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/>
  </g></svg>`

function renderLogo() {
  return new Promise((resolve) => {
    const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
    win.webContents.setFrameRate(5)
    let done = false
    win.webContents.on('paint', (_event, _dirty, image) => {
      if (done || image.getSize().width < 256) return
      done = true
      resolve(image)
      win.destroy()
    })
    win.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${LOGO.replace('<svg ', '<svg width="256" height="256" ')}</body></html>`))
  })
}

// An .ico holding PNG pictures at several sizes (Windows picks the right one for the taskbar, Start, and so on).
function writeIco(image, file) {
  const sizes = [256, 128, 64, 48, 32, 24, 16]
  const pngs = sizes.map((s) => (s === 256 ? image : image.resize({ width: s, height: s, quality: 'best' })).toPNG())
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((s, i) => {
    const at = 6 + 16 * i
    header.writeUInt8(s === 256 ? 0 : s, at)
    header.writeUInt8(s === 256 ? 0 : s, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(pngs[i].length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += pngs[i].length
  })
  fs.writeFileSync(file, Buffer.concat([header, ...pngs]))
}

app.whenReady().then(async () => {
  const logo = await renderLogo()
  fs.writeFileSync(ICON_PNG, logo.toPNG())
  writeIco(logo, ICON_ICO)
  console.log('icon made')

  // A copy of Electron, renamed Kotatsu.exe, with Kotatsu's icon and name.
  const dist = path.join(ROOT, 'node_modules', 'electron', 'dist')
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.cpSync(dist, OUT, { recursive: true })
  fs.renameSync(path.join(OUT, 'electron.exe'), path.join(OUT, 'Kotatsu.exe'))
  fs.rmSync(path.join(OUT, 'resources', 'default_app.asar'), { force: true })
  const version = require(path.join(ROOT, 'package.json')).version
  execFileSync(path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'), [
    path.join(OUT, 'Kotatsu.exe'),
    '--set-icon', ICON_ICO,
    '--set-version-string', 'ProductName', 'Kotatsu',
    '--set-version-string', 'FileDescription', 'Kotatsu',
    '--set-version-string', 'CompanyName', 'Kotatsu',
    '--set-version-string', 'OriginalFilename', 'Kotatsu.exe',
    '--set-version-string', 'InternalName', 'Kotatsu',
    '--set-file-version', version,
    '--set-product-version', version,
  ])

  // The app inside just starts the real code in this folder.
  const inner = path.join(OUT, 'resources', 'app')
  fs.mkdirSync(inner, { recursive: true })
  fs.writeFileSync(path.join(inner, 'package.json'), JSON.stringify({ name: 'kotatsu', productName: 'Kotatsu', version, main: 'start.js', type: 'module' }, null, 2))
  fs.writeFileSync(path.join(inner, 'start.js'), "// Runs Kotatsu's code from the main folder, so the app always has the latest version.\nimport '../../../main.js'\n")
  console.log('made', path.join(OUT, 'Kotatsu.exe'))
  app.quit()
})
