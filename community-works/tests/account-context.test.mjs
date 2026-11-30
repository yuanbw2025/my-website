import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import router, { fetchWithAccount } from '../../api/community.mjs'
import { accountActor, withAccountActor } from '../server/_lib/account-context.js'
const uid = randomUUID(), other = randomUUID(), sid = randomUUID(), submission = randomUUID()
const request = (route, options = {}) => new Request('https://community.example.test/api/community?route=' + route, options)
function configure() {
  Object.assign(process.env, { COMMUNITY_ACCOUNTS_REQUIRED: '1', COMMUNITY_ACCEPTING_SUBMISSIONS: '1',
    COMMUNITY_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    COMMUNITY_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public', COMMUNITY_SUPABASE_SECRET_KEY: 'synthetic-secret' })
}
test('no query, header or cookie creates trusted identity; server context is request-local and temporary', async () => {
  configure(); const original = globalThis.fetch
  globalThis.fetch = async () => { throw Error('must not reach data') }
  try {
    for (const route of ['publications', 'publication&slug=story', 'publication-part&slug=story', 'social&scope=shelf', 'conversation&slug=story']) {
      const response = await router.fetch(request(route + '&uid=' + uid, { headers: {
        'x-user-id': uid, 'x-sf-account-uid': uid, cookie: '__Host-sf_account=' + 'a'.repeat(43) } }))
      assert.equal(response.status, 401)
    }
    assert.equal((await router.fetch(request('publications&route=review'))).status, 404)
    const a = request('social'), b = request('social')
    await Promise.all([withAccountActor(a, uid, async () => {
      await Promise.resolve(); assert.equal(accountActor(a), uid)
      await assert.rejects(withAccountActor(a, other, async () => {}), /invalid_account_context/)
    }), withAccountActor(b, other, async () => { await Promise.resolve(); assert.equal(accountActor(b), other) })])
    assert.equal(accountActor(a), null); assert.equal(accountActor(b), null)
    await assert.rejects(withAccountActor(a, uid, async () => { throw Error('handler failed') }), /handler failed/)
    assert.equal(accountActor(a), null)
  } finally { globalThis.fetch = original }
})
test('website session reads private shelf and writes likes without provider token; no reviewer escalation', async () => {
  configure(); const original = globalThis.fetch; const calls = []
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers.apikey, 'synthetic-secret'); assert.equal(init.headers.Authorization, undefined)
    assert(url.pathname.startsWith('/rest/v1/rpc/community_social_'))
    calls.push(JSON.parse(init.body)); assert.equal(calls.at(-1).p_actor_uid, uid)
    return Response.json({ ok: true, items: [] })
  }
  try {
    assert.equal((await fetchWithAccount(request('social&scope=shelf'), uid)).status, 200)
    assert.equal((await fetchWithAccount(request('social', { method: 'POST', body: JSON.stringify({ action: 'like', slug: 'example', value: true }) }), uid)).status, 200)
    assert.equal(calls.length, 2)
    assert.equal((await fetchWithAccount(request('reports&scope=queue'), uid)).status, 403)
    assert.equal(calls.length, 2)
  } finally { globalThis.fetch = original }
})
test('cookie submission uses the shared private verifier, preserves hash and moderation checks, and cannot choose another owner', async () => {
  configure(); const original = globalThis.fetch
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'novel', title: 'Synthetic fixture', description: '', genres: [], chapters: [{ title: 'Test', content: 'Synthetic verification fixture.' }] }))
  const digest = createHash('sha256').update(bytes).digest('hex')
  let validHash = true, inserts = 0, patches = 0
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers.apikey, 'synthetic-secret')
    assert(!url.pathname.startsWith('/auth/') && !url.pathname.startsWith('/functions/'))
    if (url.pathname.startsWith('/storage/')) return new Response(bytes)
    if (url.pathname.endsWith('/community_upload_sessions')) {
      assert.equal(url.searchParams.get('owner_uid'), 'eq.' + uid)
      if (init.method === 'PATCH') { patches++; return Response.json([]) }
      return Response.json([{ id: sid, owner_uid: uid, kind: 'novel', object_path: uid + '/' + sid + '/snapshot.json',
        sha256: validHash ? digest : '0'.repeat(64), byte_length: bytes.byteLength, status: 'created', expires_at: new Date(Date.now() + 60000).toISOString() }])
    }
    assert(url.pathname.endsWith('/community_submissions'))
    if (init.method !== 'POST') { assert.equal(url.searchParams.get('owner_uid'), 'eq.' + uid); return Response.json([]) }
    const body = JSON.parse(init.body); inserts++
    assert.equal(body.owner_uid, uid); assert.equal(body.sha256, digest); assert.equal(body.status, 'submitted')
    return Response.json([{ id: submission }])
  }
  const send = () => fetchWithAccount(request('submissions', { method: 'POST', body: JSON.stringify({
    sessionId: sid, rightsConfirmed: true, publicPenName: 'Synthetic', license: 'all-rights-reserved', ownerUid: other,
  }) }), uid)
  try {
    assert.equal((await send()).status, 201); assert.equal(inserts, 1); assert.equal(patches, 1)
    validHash = false
    assert.equal((await send()).status, 422); assert.equal(inserts, 1); assert.equal(patches, 1)
    process.env.COMMUNITY_ACCEPTING_SUBMISSIONS = '0'
    assert.equal((await send()).status, 503)
  } finally { globalThis.fetch = original }
})
