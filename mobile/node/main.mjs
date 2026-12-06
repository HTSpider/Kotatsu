// Kotatsu's server on the phone: the same server as on the PC (bundled by build-node.mjs), started by the app.
// The app passes KOTATSU_DATA (its private folder), KOTATSU_MEDIA (where downloads go) and KOTATSU_PORT.
import fs from 'node:fs'
import path from 'node:path'

process.env.KOTATSU_PHONE_APP = '1'
// IPv4 first: the phone's Node (18) doesn't fall back from IPv6, so on a network without IPv6 (much home Wi-Fi, the
// emulator) a site with IPv6 addresses (behind Cloudflare, for one) failed outright with "fetch failed" (2026-12-01).
;(await import('node:dns')).setDefaultResultOrder('ipv4first')
// Problems are also written straight to data/boot-log.txt: when the server stops, console lines still waiting to be
// written are lost, and this file is what tells why.
const bootLog = (text) => { try { fs.appendFileSync(path.join(process.env.KOTATSU_DATA || '.', 'boot-log.txt'), `${new Date().toISOString()} ${text}\n`) } catch { /* nowhere to write */ } }
process.on('uncaughtException', (error) => { console.error('uncaught:', error?.stack || error); bootLog(`uncaught: ${error?.stack || error}`) })
process.on('unhandledRejection', (error) => { console.error('unhandled:', error?.stack || error); bootLog(`unhandled: ${error?.stack || error}`) })
process.on('exit', (code) => bootLog(`stopped (${code})`))

// No internet (a phone away from Wi-Fi and data): once a website's name can't be looked up, other websites aren't
// tried for 10 seconds, so pages answer straight away from what this phone has saved instead of waiting each time.
// Addresses on your own network (your PC) are never held back.
const realFetch = globalThis.fetch
let offlineUntil = 0
globalThis.kotatsuOffline = () => Date.now() < offlineUntil
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input)
  const named = !/^https?:\/\/(\d+\.\d+\.\d+\.\d+|localhost|\[)/.test(url)
  if (named && Date.now() < offlineUntil) throw new TypeError('fetch failed: no internet connection')
  try {
    return await realFetch(input, init)
  } catch (error) {
    const why = String(error?.cause?.code || error?.cause?.message || error?.message || '')
    if (named && /ENOTFOUND|EAI_AGAIN/.test(why)) offlineUntil = Date.now() + 10000
    throw error
  }
}

bootLog(`starting (${process.env.KOTATSU_BUILT || 'built-in'}, Node ${process.version})`)
try {
  const { startServer } = await import('../../server/server.js')
  const port = await startServer()
  bootLog(`ready on ${port}`)
  // Started fine: the app's safety net (NodeRunner.java) keeps this copy.
  if (process.env.KOTATSU_STARTING) try { fs.rmSync(process.env.KOTATSU_STARTING, { force: true }) } catch { /* fine */ }
  console.log(`KOTATSU_READY ${port}`)
} catch (error) {
  bootLog(`couldn't start: ${error?.stack || error}`)
  throw error
}
