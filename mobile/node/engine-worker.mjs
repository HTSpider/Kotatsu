// On the phone the torrent engine runs in a worker thread instead of an Electron utility process. This gives it the
// same process.parentPort it has on the PC, then starts it.
import { parentPort } from 'node:worker_threads'

// The ports the engine is handed behave like Electron's: their messages arrive as { data }.
const wrap = (port) => ({
  postMessage: (value) => port.postMessage(value),
  close: () => port.close(),
  start: () => port.start?.(),
  on: (event, fn) => port.on(event, event === 'message' ? (value) => fn({ data: value }) : fn),
})
process.parentPort = {
  postMessage: (msg) => parentPort.postMessage(msg),
  on: (event, fn) => parentPort.on(event, (m) => fn({ data: m.data, ports: (m.ports || []).map(wrap) })),
}
await import('../../server/engine.mjs')
