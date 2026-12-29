import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import {
  binaryPath, findSkyfall, getModel, modelUrl, setModel, skyfallCandidates, sha256File,
} from '../lib/core.js'

const catalog = JSON.parse(await readFile(new URL('../lib/models.json', import.meta.url), 'utf8'))

test('catalog: default is uncensored, coreai is NPU, all pinned', () => {
  assert.equal(catalog.defaultModel, 'uncensored-max')
  const def = getModel(catalog, catalog.defaultModel)
  assert.equal(def.uncensored, true)
  assert.match(def.sha256, /^[0-9a-f]{64}$/)
  assert.ok(def.bytes > 1e9)
  const npu = getModel(catalog, 'coreai-npu')
  assert.equal(npu.npu, true)
  assert.equal(npu.backend, 'coreai')
  assert.throws(() => getModel(catalog, 'nope'), /unknown model/)
})

test('findSkyfall honours SKYFALL_APP and /Applications order', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skyfall-home-'))
  const app = join(home, 'Skyfall.app')
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(binaryPath(app), '#!/bin/sh\n')
  assert.equal(findSkyfall(home, { SKYFALL_APP: app }).binary, binaryPath(app))
  // A bad SKYFALL_APP falls through to /Applications (present on this dev Mac).
  assert.equal(findSkyfall(home, { SKYFALL_APP: join(home, 'nope') })?.binary, '/Applications/Skyfall.app/Contents/MacOS/Skyfall')
  assert.ok(skyfallCandidates(home, {}).includes('/Applications/Skyfall.app'))
})

test('modelUrl pins revision', () => {
  const u = modelUrl(getModel(catalog, 'uncensored-max'))
  assert.match(u, /PeppX\/gemma-4-e2b-uncensored-litertlm\/resolve\/0adcc4e5/)
})

test('setModel downloads, verifies sha256, writes installed-model.json', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skyfall-home-'))
  const model = { ...getModel(catalog, 'uncensored-max'), file: 'm.litertlm', bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
  const cat = { models: [model], defaultModel: 'uncensored-max' }
  const fetchImpl = async () => new Response(Buffer.from('abc'), { headers: { 'content-length': '3' } })
  const r = await setModel(cat, 'uncensored-max', { home, fetchImpl, enableAgents: false })
  assert.equal(r.sha256, model.sha256)
  assert.equal(await sha256File(join(home, 'Library', 'Application Support', 'Skyfall', 'models', 'm.litertlm')), model.sha256)
  const installed = JSON.parse(await readFile(join(home, 'Library', 'Application Support', 'Skyfall', 'models', 'installed-model.json'), 'utf8'))
  assert.equal(installed.sha256, model.sha256)
})
