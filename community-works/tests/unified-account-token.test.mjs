import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { legacyAccountAccess, unifiedAccountsRequired } from '../shared/account-access.js'
import { uidFromToken } from '../server/_lib/reports.js'
const uid = randomUUID(), sid = randomUUID()
const user = { id: uid, email: 'synthetic@example.test', email_confirmed_at: '2026-01-01T00:00:00Z', is_anonymous: false }
const config = { base: new URL('https://abcdefghijklmnopqrst.supabase.co'), secret: 'synthetic-server-key', publishable: 'synthetic-public-key' }
const jwt = (claims = {}) => 'Bearer ' + ['synthetic', Buffer.from(JSON.stringify({ sub: uid, session_id: sid, exp: Math.floor(Date.now() / 1000) + 600, role: 'authenticated', ...claims })).toString('base64url'), 'signature'].join('.')
test('verified legacy identity still needs fresh database authority; denied sessions cannot reach owner operations', async () => {
  process.env.COMMUNITY_ACCOUNTS_REQUIRED = '1'
  try {
    let allowed = true, calls = 0
    const authorization = jwt()
    const fetcher = async (url, init) => {
      if (url.pathname === '/auth/v1/user') { assert.equal(init.headers.Authorization, authorization); return Response.json(user) }
      assert.equal(url.pathname, '/rest/v1/rpc/community_account_access')
      assert.deepEqual(JSON.parse(init.body), { p_actor_uid: uid, p_session_id: sid })
      assert.equal(init.headers.apikey, config.secret); assert.equal(init.redirect, 'error'); calls++
      return Response.json(allowed)
    }
    assert.equal(await uidFromToken(config, authorization, fetcher), uid)
    allowed = false
    assert.equal(await uidFromToken(config, authorization, fetcher), null)
    assert.equal(calls, 2) // no stale positive cache
    await assert.rejects(uidFromToken(config, authorization, async url => url.pathname === '/auth/v1/user' ? Response.json(user) : new Response('', { status: 503 })), /account_authority_unavailable/)
  } finally { delete process.env.COMMUNITY_ACCOUNTS_REQUIRED }
})
test('rejects anonymous, unverified, mismatched, expired and sessionless identities before any authority call', async () => {
  const never = async () => { throw Error('must not call authority') }
  for (const candidate of [{ ...user, is_anonymous: true }, { ...user, email_confirmed_at: null }, { ...user, deleted_at: '2026-01-01' }])
    assert.equal(await legacyAccountAccess(config, jwt(), candidate, never), false)
  for (const token of [jwt({ session_id: undefined }), jwt({ sub: randomUUID() }), jwt({ exp: 1 }), 'Bearer invalid'])
    assert.equal(await legacyAccountAccess(config, token, user, never), false)
  for (const value of [{ allowed: true }, 'true', ' '.repeat(65)])
    await assert.rejects(legacyAccountAccess(config, jwt(), user, async () => typeof value === 'string' && value.length > 64 ? new Response(value) : Response.json(value)), /account_authority_unavailable/)
  assert.equal(unifiedAccountsRequired('1'), true)
  assert.equal(unifiedAccountsRequired(undefined), false)
  assert.throws(() => unifiedAccountsRequired('typo'), /configuration/)
})
