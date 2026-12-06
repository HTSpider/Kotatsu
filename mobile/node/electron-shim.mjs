// On the phone there is no Electron: Kotatsu's server runs in plain Node (nodejs-mobile). This stands in for the few
// Electron things the server uses, so the same server code runs on the PC and the phone. The build (build-node.mjs)
// points every `import ... from 'electron'` here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker, MessageChannel } from 'node:worker_threads'
import { EventEmitter } from 'node:events'

const DATA = process.env.KOTATSU_DATA || path.join(os.tmpdir(), 'kotatsu')
const MEDIA = process.env.KOTATSU_MEDIA || path.join(DATA, 'media')
const PATHS = { userData: DATA, appData: DATA, videos: MEDIA, temp: process.env.TMPDIR || os.tmpdir(), home: DATA, downloads: MEDIA }

export const app = {
  getPath: (name) => PATHS[name] || DATA,
  setPath: (name, value) => { PATHS[name] = value },
  getVersion: () => process.env.KOTATSU_VERSION || '1.0.0',
  getName: () => 'Kotatsu',
  isPackaged: true,
}

// "Move to the Recycle Bin": a phone has none, so finished downloads are simply deleted.
export const shell = {
  trashItem: async (target) => fs.promises.rm(target, { recursive: true, force: true }),
  openExternal: async () => {},
  showItemInFolder: () => {},
}

export const session = { defaultSession: { clearCache: async () => {}, getCacheSize: async () => 0, clearStorageData: async () => {} } }
export const BrowserWindow = { getAllWindows: () => [] }
// Windows notifications: the phone app shows its own (it asks the server what's new).
export class Notification {
  static isSupported() { return false }
  show() {}
  on() {}
}

// Electron's message ports hand over { data } events; Node's hand over the value itself.
class PortMain extends EventEmitter {
  constructor(port) {
    super()
    this.port = port
    port.on('message', (value) => this.emit('message', { data: value }))
    port.on('close', () => this.emit('close'))
  }
  postMessage(value) { this.port.postMessage(value) }
  start() { this.port.start?.() }
  close() { this.port.close() }
}
export class MessageChannelMain {
  constructor() {
    const { port1, port2 } = new MessageChannel()
    this.port1 = new PortMain(port1)
    this.port2 = port2 // handed to the engine as it is
  }
}

// The torrent engine's own process becomes a worker thread (engine-worker.mjs wraps engine.mjs).
export const utilityProcess = {
  fork() {
    const worker = new Worker(new URL('./engine-worker.mjs', import.meta.url))
    const child = new EventEmitter()
    worker.on('message', (msg) => child.emit('message', msg))
    worker.on('exit', (code) => child.emit('exit', code))
    worker.on('error', (error) => console.error('torrent engine:', error))
    child.postMessage = (msg, transfer = []) => {
      const ports = transfer.map((p) => p.port || p)
      worker.postMessage({ data: msg, ports }, ports)
    }
    child.kill = () => worker.terminate()
    return child
  },
}

export default { app, shell, session, BrowserWindow, Notification, MessageChannelMain, utilityProcess }
