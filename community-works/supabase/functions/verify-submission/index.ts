import { verifyUpload } from '../../../server/_lib/verify-upload.js'
import { legacyAccountAccess, unifiedAccountsRequired } from '../../../shared/account-access.js'

const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function answer(status: number, data: Record<string, unknown>): Response {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders })
}

function credentials() {
  const url = Deno.env.get('SUPABASE_URL')
  const publishable = Deno.env.get('COMMUNITY_PUBLISHABLE_KEY')
  const secret = Deno.env.get('COMMUNITY_SECRET_KEY')
  if (!url || !publishable || !secret) return null
  try {
    const base = new URL(url)
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null
    return { base, publishable, secret }
  } catch { return null }
}

async function ownerFromToken(base: URL, publishable: string, secret: string, authorization: string): Promise<string | null> {
  if (!/^Bearer [A-Za-z0-9._-]{40,}$/.test(authorization)) return null
  const result = await fetch(new URL('/auth/v1/user', base), {
    headers: { apikey: publishable, Authorization: authorization }, signal: AbortSignal.timeout(8000),
  })
  if (!result.ok) return null
  const user = await result.json()
  if (unifiedAccountsRequired(Deno.env.get('COMMUNITY_ACCOUNTS_REQUIRED')) &&
      !await legacyAccountAccess({ base, secret }, authorization, user)) return null
  return typeof user?.id === 'string' && uuid.test(user.id) ? user.id : null
}

Deno.serve(async request => {
  if (request.method !== 'POST') return answer(405, { error: 'method_not_allowed' })
  if (Deno.env.get('COMMUNITY_ACCEPTING_SUBMISSIONS') !== '1') return answer(503, { error: 'intake_paused' })
  const config = credentials()
  if (!config) return answer(503, { error: 'submission_unavailable' })
  let ownerUid: string | null
  try { ownerUid = await ownerFromToken(config.base, config.publishable, config.secret, request.headers.get('authorization') ?? '') }
  catch { return answer(503, { error: 'auth_unavailable' }) }
  if (!ownerUid) return answer(401, { error: 'authentication_required' })
  return verifyUpload(request, config, ownerUid)
})
