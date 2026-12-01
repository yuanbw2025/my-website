const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export function unifiedAccountsRequired(value) {
  if (value === '1') return true
  if (value === undefined || value === '0') return false
  throw new Error('account_configuration_unavailable')
}

/** Call only after /auth/v1/user validated this exact bearer. Signature validity
 * alone cannot prove current account access or provider-session revocation. */
export async function legacyAccountAccess(config, authorization, user, fetcher = fetch) {
  if (!user || !uuid.test(user.id ?? '') || user.is_anonymous !== false ||
      typeof user.email !== 'string' || !user.email || !user.email_confirmed_at || user.deleted_at) return false
  const match = /^Bearer [A-Za-z0-9_-]{1,8192}\.([A-Za-z0-9_-]{1,8192})\.[A-Za-z0-9_-]{1,8192}$/.exec(authorization ?? '')
  if (!match) return false
  let claims
  try { claims = JSON.parse(atob(match[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - match[1].length % 4) % 4))) }
  catch { return false }
  if (claims.sub !== user.id || claims.role !== 'authenticated' || !uuid.test(claims.session_id ?? '') ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now() / 1000) return false
  if (!config.secret) throw new Error('account_configuration_unavailable')
  const result = await fetcher(new URL('/rest/v1/rpc/community_account_access', config.base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { apikey: config.secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_actor_uid: user.id, p_session_id: claims.session_id }),
  })
  if (!result.ok || !result.body) throw new Error('account_authority_unavailable')
  const reader = result.body.getReader(); let size = 0; const parts = []
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break
      size += next.value.byteLength; if (size > 64) throw new Error('account_authority_unavailable')
      parts.push(next.value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  const bytes = new Uint8Array(size); let offset = 0
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength }
  let value
  try { value = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new Error('account_authority_unavailable') }
  if (typeof value !== 'boolean') throw new Error('account_authority_unavailable')
  return value
}
