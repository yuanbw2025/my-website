import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { handleMySubmissions, handleAppeals } from '../server/_lib/owner.js'
import { handleReports } from '../server/_lib/reports.js'
import statusRoute from '../server/v1/submission-status.js'
import { readOwnRecords } from '../server/_lib/owner-read.js'

const uid = randomUUID(), other = randomUUID(), sid = randomUUID()
const token = 'Bearer synthetic.' + Buffer.from(JSON.stringify({ sub: uid, session_id: sid,
  role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url') + '.signature'
test('all four owner reads bind server identity, project only owner fields and fail closed after revocation', async () => {
  const saved = { ...process.env }, originalFetch = globalThis.fetch
  Object.assign(process.env, { COMMUNITY_ACCOUNTS_REQUIRED: '1',
    COMMUNITY_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    COMMUNITY_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public', COMMUNITY_SUPABASE_SECRET_KEY: 'synthetic-secret' })
  const cases = [
    [handleMySubmissions, 'my-submissions', 'community_submissions', 'owner_uid', 200],
    [handleAppeals, 'appeals?scope=mine', 'community_appeals', 'owner_uid', 200],
    [handleReports, 'reports?scope=mine', 'community_reports', 'reporter_uid', 200],
    [request => statusRoute.fetch(request), 'submission-status?id=' + other, 'community_submissions', 'owner_uid', 404],
  ]
  try {
    for (const [handler, path, table, owner, status] of cases) {
      let allowed = true, reads = 0
      const fetcher = async (url, init) => {
        if (url.pathname === '/auth/v1/user') return Response.json({ id: uid, email: 'synthetic@example.test',
          email_confirmed_at: '2026-01-01T00:00:00Z', is_anonymous: false })
        if (url.pathname === '/rest/v1/rpc/community_account_access') return Response.json(allowed)
        reads++
        assert.equal(url.pathname, '/rest/v1/' + table)
        assert.equal(url.searchParams.get(owner), 'eq.' + uid)
        assert.equal(url.searchParams.has('or'), false)
        assert.equal(url.searchParams.get('select').includes('*'), false)
        assert.equal(url.searchParams.get('select').includes('private_note'), false)
        assert.equal(init.headers.apikey, 'synthetic-secret')
        assert.equal(init.headers.Authorization, undefined)
        assert.equal(init.redirect, 'error')
        return Response.json([])
      }
      globalThis.fetch = fetcher
      const request = () => new Request('https://example.test/api/community/v1/' + path +
        (path.includes('?') ? '&' : '?') + 'owner_uid=' + other + '&select=*&or=(owner_uid.neq.' + uid + ')',
      { headers: { Authorization: token } })
      assert.equal((await handler(request(), fetcher)).status, status)
      assert.equal(reads, 1)
      allowed = false
      assert.equal((await handler(request(), fetcher)).status, 401)
      assert.equal(reads, 1)
    }
    const config = { base: new URL(process.env.COMMUNITY_SUPABASE_URL), secret: 'synthetic' }
    const never = async () => { throw Error('unexpected read') }
    await assert.rejects(readOwnRecords(config, 'submissions', 'x.or.owner_uid', token, never), /invalid_owner_read/)
    await assert.rejects(readOwnRecords(config, 'submissions', uid, token, never,
      { field: 'owner_uid', value: other }), /invalid_owner_lookup/)
    await assert.rejects(readOwnRecords(config, 'reviewers', uid, token, never), /invalid_owner_read/)
  } finally {
    globalThis.fetch = originalFetch
    for (const key of ['COMMUNITY_ACCOUNTS_REQUIRED', 'COMMUNITY_SUPABASE_URL', 'COMMUNITY_SUPABASE_PUBLISHABLE_KEY', 'COMMUNITY_SUPABASE_SECRET_KEY'])
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]
  }
})
