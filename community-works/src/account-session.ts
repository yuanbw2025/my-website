import type { Session } from '@supabase/supabase-js'
export type WebsiteSession = { kind: 'website'; user: { id: string }; csrf: string; expiresAt: number }
export type CommunitySession = Session | WebsiteSession
export const isWebsiteSession = (session: CommunitySession): session is WebsiteSession => 'kind' in session && session.kind === 'website'
export function sessionKey(session: CommunitySession | null | undefined): string {
  return !session ? '' : isWebsiteSession(session) ? session.user.id + ':' + session.csrf : session.access_token
}
export function sessionHeaders(session: CommunitySession): Record<string, string> {
  return isWebsiteSession(session) ? { 'X-CSRF-Token': session.csrf } : { Authorization: 'Bearer ' + session.access_token }
}
export const websiteAccounts = import.meta.env.VITE_COMMUNITY_ACCOUNTS_REQUIRED === '1'
let pending: Promise<WebsiteSession | null> | undefined
/** Deduplicate only concurrent reads, never cache a positive authorization. */
export function readWebsiteSession(): Promise<WebsiteSession | null> {
  if (!pending) pending = (async () => {
    const response = await fetch('/account/session', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw Error('account_unavailable')
    const value = await response.json()
    if (value?.authenticated === false) return null
    if (value?.authenticated !== true || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.userId) ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.csrf) || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) throw Error('invalid_account_session')
    return { kind: 'website' as const, user: { id: value.userId }, csrf: value.csrf, expiresAt: value.expiresAt }
  })().finally(() => { pending = undefined })
  return pending
}
