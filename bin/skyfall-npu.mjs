#!/usr/bin/env node
/** Standalone CLI: status | install | model <id> | doctor | tools */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { doctorReport, installApp, mcpTools, setModel, status, findSkyfall } from '../lib/core.js'

const here = dirname(fileURLToPath(import.meta.url))
const catalog = JSON.parse(await readFile(join(here, '..', 'lib', 'models.json'), 'utf8'))
const [cmd, arg] = process.argv.slice(2)
const progress = ({ done, total }) => process.stderr.write(`\r${done}/${total || '?'} bytes`)

switch (cmd) {
  case 'status': console.log(JSON.stringify(await status(catalog), null, 2)); break
  case 'doctor': console.log(doctorReport(await status(catalog))); break
  case 'install': console.log(JSON.stringify(await installApp(catalog, { onProgress: progress }), null, 2)); break
  case 'model': console.log(JSON.stringify(await setModel(catalog, arg || catalog.defaultModel, { onProgress: progress }), null, 2)); break
  case 'tools': {
    const f = findSkyfall()
    if (!f) { console.error('Skyfall.app not found'); process.exit(1) }
    console.log(JSON.stringify(await mcpTools(f.binary), null, 2))
    break
  }
  default:
    console.log('Usage: skyfall-npu.mjs status|doctor|install|model <uncensored-max|uncensored-heretic|coreai-npu>|tools')
    process.exit(cmd ? 1 : 0)
}
