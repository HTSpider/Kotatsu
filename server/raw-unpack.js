// Takes volumes out of a downloaded archive, on a thread of its own: an all-in-one download can be 20 GB, and unpacking it
// on Kotatsu's own thread froze the whole app until Windows closed it. Started by raws.js.
import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { createExtractorFromFile } from 'node-unrar-js'

const { file, out, inside } = workerData
if (inside === undefined) {
  // What it holds, without unpacking anything.
  const extractor = await createExtractorFromFile({ filepath: file })
  parentPort.postMessage([...extractor.getFileList().fileHeaders].filter((f) => !f.flags.directory).map((f) => ({ name: f.name, size: f.unpSize })))
} else {
  // One volume (a folder of pictures, or a file) or, with '', everything.
  fs.mkdirSync(out, { recursive: true })
  const extractor = await createExtractorFromFile({ filepath: file, targetPath: out })
  const wanted = (f) => !inside || f.name === inside || f.name.startsWith(`${inside}/`)
  let count = 0
  for (const f of extractor.extract({ files: wanted }).files) if (!f.fileHeader.flags.directory) count++ // walking the list is what writes them out
  parentPort.postMessage(count)
}
