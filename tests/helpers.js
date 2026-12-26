// Lets server modules that import Electron load under plain Node: Electron's app is faked, with a scratch folder.
import { mock } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kotatsu-test-'))
mock.module('electron', { namedExports: { app: { getPath: () => scratch, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() }, shell: {} } })
