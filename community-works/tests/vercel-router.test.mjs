import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import router from '../../api/community.mjs'

test('the deployed entry loads as ESM without Node syntax detection', () => {
  const entry = new URL('../../api/community.mjs', import.meta.url).href
  const result = spawnSync(process.execPath, [
    '--no-experimental-detect-module', '--input-type=module', '-e',
    `const { default: router } = await import(${JSON.stringify(entry)});\n` +
      `const response = await router.fetch(new Request('https://site.example/api/community?route=unknown'));\n` +
      `if (response.status !== 404) throw new Error('route guard did not run');`,
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('portal manifest preserves explicit community routes for protected gateway packaging', () => {
  const entries = readdirSync(new URL('../../api/', import.meta.url)).filter(name => /\.[cm]?js$/.test(name))
  assert.deepEqual(entries, ['community.mjs'])
  const config = JSON.parse(readFileSync(new URL('../../account-portal-routes.json', import.meta.url), 'utf8'))
  for (const name of ['publication', 'publication-toc', 'publication-part', 'submission-status']) {
    assert(config.rewrites.some(row => row.destination.startsWith(`/api/community?route=${name}&`)))
  }
  assert(config.rewrites.some(row => row.source === '/api/community/v1/:route' &&
    row.destination === '/api/community?route=:route'))
})

test('unknown routes fail closed and known routes enter their handler', async () => {
  assert.equal((await router.fetch(new Request('https://site.example/api/community?route=unknown'))).status, 404)
  const response = await router.fetch(new Request('https://site.example/api/community?route=publications'))
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'catalog_unavailable')
})

test('protected build retains the embedded review route in the portal manifest', () => {
  const config = JSON.parse(readFileSync(new URL('../../account-portal-routes.json', import.meta.url), 'utf8'))
  assert(config.rewrites.some(row => row.source === '/community-works/review/embed' && row.destination === '/community-works/index.html'))
  // Response CSP/no-referrer now belongs to the pinned platform community-site
  // gateway, whose HTTP tests verify headers. The browser suite here verifies
  // trusted parent, nonce, capability-only login and revoked authority.
})

// The manifest above is input to packaging, never an unauthenticated deployment.
test('Vercel builds the pinned protected gateway without a public static fallback', () => {
  const config=JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url),'utf8'))
  assert.equal(config.buildCommand,'node account-build.mjs')
  assert.equal(config.rewrites,undefined)
  const pin=JSON.parse(readFileSync(new URL('../../account-build.json', import.meta.url),'utf8'))
  assert.equal(pin.surface,'community')
  assert.match(pin.platformCommit,/^[a-f0-9]{40}$/)
})
