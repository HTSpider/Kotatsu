// Kotatsu on your phone. The phone app (or the phone's browser) shows this PC's Kotatsu over your home Wi-Fi: the same
// library, progress and downloads, because it is the same Kotatsu. Off until you turn it on in Settings.
// Only a phone that has scanned the code from Settings (or typed its 6 digits) gets in.
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import QRCode from 'qrcode'
import { settings, saveSettings } from './store.js'
import { note } from './log.js'

const PORT = Number(process.env.KOTATSU_PHONE_PORT) || 8787
const APK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'kotatsu.apk')
let server = null
let problem = ''
let handlePage = null

const sameText = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
// Which of this PC's addresses a phone on the same Wi-Fi can reach (home networks first).
function addresses() {
  const found = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) found.push(a.address)
  }
  return found.sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')))
}

// The 6 digits for typing instead of scanning: good for ten minutes, and replaced after a few wrong tries.
let code = null
function currentCode() {
  if (!code || Date.now() > code.until || code.wrong >= 5) code = { digits: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), until: Date.now() + 10 * 60000, wrong: 0 }
  return code
}

function reply(res, status, body, headers = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...headers })
  res.end(data)
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://kotatsu')
  const token = settings.phone?.token || ''
  if (req.method === 'OPTIONS') return reply(res, 204, '', { 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, POST' })
  // Lets the phone app find this PC again when its address has changed (the id says it's the Kotatsu it was linked to).
  if (url.pathname === '/phone/hello') {
    const key = url.searchParams.get('key') || ''
    return reply(res, 200, { kotatsu: true, id: crypto.createHash('sha256').update(token).digest('hex').slice(0, 12), linked: Boolean(token && key && sameText(key, token)) })
  }
  if (url.pathname === '/phone/pair' && req.method === 'POST') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let typed = ''
    try { typed = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).code || '').replace(/\D/g, '') } catch { /* not a code */ }
    const now = currentCode()
    if (typed.length === 6 && sameText(typed, now.digits)) {
      code = null
      return reply(res, 200, { key: token })
    }
    now.wrong++
    return reply(res, 403, { error: "That code isn't right. Check the 6 digits in Kotatsu's Settings on your PC." })
  }
  // The app itself, for installing from the phone's browser.
  if (url.pathname === '/phone/kotatsu.apk' && fs.existsSync(APK)) {
    res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': fs.statSync(APK).size, 'Content-Disposition': 'attachment; filename="Kotatsu.apk"' })
    return fs.createReadStream(APK).pipe(res)
  }
  const cookie = /(?:^|;\s*)kotatsu_phone=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] || ''
  const given = url.searchParams.get('key') || ''
  if (token && given && sameText(given, token)) {
    // First visit from the code: remember this phone for a year, and drop the key from the address.
    res.writeHead(302, { Location: '/', 'Set-Cookie': `kotatsu_phone=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`, 'Cache-Control': 'no-store' })
    return res.end()
  }
  // A TV being cast to can't hold the phone's cookie: the video and its subtitle lines also open with the key in the link.
  // (and the phone app's own player, which has no cookie either, for web videos it plays from this PC)
  const castKey = /^\/(media|cast-subs|raw|api\/private\/relay)\//.test(url.pathname) ? url.searchParams.get('k') || '' : ''
  if (token && castKey && sameText(castKey, token)) {
    req.fromPhone = true
    return handlePage(req, res)
  }
  if (!token || !sameText(cookie, token)) {
    return reply(res, 401, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kotatsu</title>
<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0C0C0E;color:#EDEDF0;font:16px system-ui;text-align:center;padding:24px;box-sizing:border-box">
<div><h1 style="font-size:22px">Kotatsu</h1><p>This phone isn't linked yet.</p><p style="color:#9A9AA5">On your PC, open Kotatsu's Settings and scan the code under "Phone".</p></div>`)
  }
  req.fromPhone = true
  return handlePage(req, res)
}

export function start(pageHandler) {
  handlePage = pageHandler
  if (!settings.phone?.on || server) return
  listen()
}

// The phone app casting to a TV: the TV fetches the video from the phone, so the door opens (just for links that
// carry the key) even though nothing is linked through it. Returns { port, token }.
export async function openForCast(pageHandler) {
  handlePage = pageHandler
  if (!server) {
    listen()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return server ? { port: PORT, token: settings.phone.token } : { error: problem || "Couldn't open the way for the TV." }
}

function listen() {
  settings.phone = settings.phone || {}
  if (!settings.phone.token) {
    settings.phone.token = crypto.randomBytes(24).toString('hex')
    saveSettings()
  }
  problem = ''
  server = http.createServer(handle)
  server.on('error', (error) => {
    problem = error.code === 'EADDRINUSE' ? 'Another program on this PC is using the same door (port 8787).' : error.message
    note(`phone: ${problem}`)
    server = null
  })
  server.listen(PORT, process.env.KOTATSU_PHONE_HOST || '0.0.0.0', () => note(`phone: listening on ${PORT}`))
}

// This PC's address for the phone app, while the door is open (shared through the cloud mailbox, so a linked phone
// finds the PC again when the router gives it a new address).
export const lanAddress = () => (settings.phone?.on && server && addresses()[0] ? `http://${addresses()[0]}:${PORT}` : '')

export function stop() {
  server?.close()
  server?.closeAllConnections?.()
  server = null
}

// What Settings shows: whether it's on, this PC's address, the code to scan and the digits to type.
export async function info() {
  const on = Boolean(settings.phone?.on)
  const address = addresses()[0] || null
  if (!on || !address || !server) return { on, address, port: PORT, problem: on ? problem || (address ? '' : "This PC isn't on a home network right now.") : '', hasApp: fs.existsSync(APK) }
  const link = `http://${address}:${PORT}/?key=${settings.phone.token}`
  return {
    on, address, port: PORT, problem: '', hasApp: fs.existsSync(APK),
    digits: currentCode().digits,
    qr: await QRCode.toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0C0C0E', light: '#FFFFFF' } }),
  }
}

export async function turn(on) {
  settings.phone = { ...settings.phone, on: Boolean(on) }
  saveSettings()
  if (on) start(handlePage)
  else stop()
  if (on) await new Promise((resolve) => setTimeout(resolve, 300)) // long enough to hear if the port is taken
  return info()
}

// Unlinks every phone: a new key, so the old ones stop working.
export async function unlink() {
  settings.phone = { ...settings.phone, token: crypto.randomBytes(24).toString('hex') }
  saveSettings()
  code = null
  return info()
}
