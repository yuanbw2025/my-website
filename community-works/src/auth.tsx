import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState, type ReactNode } from 'react'
import { type CommunitySession, type WebsiteSession, websiteAccounts, readWebsiteSession, sessionHeaders } from './account-session'

let shared: SupabaseClient | null | undefined
let storageOnly: SupabaseClient | null | undefined
export function communityStorageClient(): SupabaseClient | null {
  if (!websiteAccounts) return communityAuthClient()
  if (storageOnly !== undefined) return storageOnly
  try {
    const url = new URL(import.meta.env.VITE_COMMUNITY_SUPABASE_URL)
    const key = import.meta.env.VITE_COMMUNITY_SUPABASE_PUBLISHABLE_KEY
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      typeof key !== 'string' || !key.startsWith('sb_publishable_')) return storageOnly = null
    // Signed upload only: never load/persist a second browser login or refresh token.
    return storageOnly = createClient(url.href, key, { auth: { persistSession: false, autoRefreshToken: false,
      detectSessionInUrl: false, storageKey: 'community-signed-upload-memory' } })
  } catch { return storageOnly = null }
}

export function useCommunitySession() {
  const [session, setSession] = useState<CommunitySession | null>(null)
  useEffect(() => {
    if (websiteAccounts) {
      let active = true
      const refresh = () => { void readWebsiteSession().then(value => { if (active) setSession(value) }).catch(() => { if (active) setSession(null) }) }
      refresh(); window.addEventListener('focus', refresh)
      return () => { active = false; window.removeEventListener('focus', refresh) }
    }
    const client = communityAuthClient()
    if (!client) return
    let active = true
    void client.auth.getSession().then(({ data }) => { if (active) setSession(data.session) }).catch(() => {})
    const { data } = client.auth.onAuthStateChange((_event, value) => { if (active) setSession(value) })
    return () => { active = false; data.subscription.unsubscribe() }
  }, [])
  return session
}

export function communityAuthClient(): SupabaseClient | null {
  if (websiteAccounts) return null
  if (shared !== undefined) return shared
  const raw = import.meta.env.VITE_COMMUNITY_SUPABASE_URL
  const key = import.meta.env.VITE_COMMUNITY_SUPABASE_PUBLISHABLE_KEY
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        typeof key !== 'string' || !key.startsWith('sb_publishable_')) return shared = null
    shared = createClient(url.toString(), key, {
      auth: { flowType: 'pkce', detectSessionInUrl: false,
        // Embedded review does not depend on third-party cookies/storage. Closing
        // the management page destroys this in-memory session; no parent tokens.
        persistSession: window.location.pathname !== '/community-works/review/embed',
        storageKey: 'storyforge-community-works-auth-v1' },
    })
    return shared
  } catch { return shared = null }
}

export function AuthGate({ children }: { children: (session: CommunitySession) => ReactNode }) {
  return websiteAccounts ? <WebsiteAuthGate>{children}</WebsiteAuthGate> : <LegacyAuthGate>{children}</LegacyAuthGate>
}

function WebsiteAuthGate({ children }: { children: (session: CommunitySession) => ReactNode }) {
  const [session, setSession] = useState<WebsiteSession | null>(null)
  const [loading, setLoading] = useState(true), [message, setMessage] = useState(''), [version, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true); setMessage('')
    void readWebsiteSession().then(value => { if (active) setSession(value) }).catch(() => {
      if (active) { setSession(null); setMessage('账号服务暂时无法连接，请重试。') }
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [version])
  if (loading) return <p role="status">正在读取登录状态…</p>
  if (!session) return <section className="auth-box"><h2>登录 StoryForge</h2>
    <p role="status">{message || '登录后即可阅读和投稿，已有社区邮箱账号可以继续使用。'}</p>
    {message ? <button onClick={() => setVersion(v => v + 1)}>重试</button> :
      <a href={'/account/start?return=' + encodeURIComponent(window.location.pathname + window.location.search)}>前往登录</a>}</section>
  return <><div className="account-bar"><span>已登录 StoryForge</span><button onClick={() => {
    void fetch('/account/logout', { method: 'POST', credentials: 'same-origin', headers: { ...sessionHeaders(session), 'Content-Type': 'application/json' },
      body: JSON.stringify({ allDevices: false }) }).then(response => {
      if (!response.ok) throw Error()
      // Use the regional home selected by the shared reader header.
      const home = document.querySelector<HTMLAnchorElement>('.site-header [data-official-home]')?.href
      window.location.assign(home && /^https:\/\/(?:global\.)?storyforge-lab\.com\//.test(home) ? home : 'https://storyforge-lab.com/')
    }).catch(() => setMessage('退出未完成，请重试。'))
  }}>退出登录</button>{message && <span role="status">{message}</span>}</div>{children(session)}</>
}

function LegacyAuthGate({ children }: { children: (session: Session) => ReactNode }) {
  const client = communityAuthClient()
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(Boolean(client))
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!client) return
    let active = true
    void client.auth.getSession().then(({ data }) => {
      if (active) { setSession(data.session); setLoading(false) }
    }).catch(() => { if (active) setLoading(false) })
    const { data: listener } = client.auth.onAuthStateChange((_event, next) => {
      if (active) { setSession(next); setLoading(false) }
    })
    return () => { active = false; listener.subscription.unsubscribe() }
  }, [client])

  if (!client) return <p role="status">社区账号服务尚未开放。</p>
  if (loading) return <p role="status">正在读取登录状态…</p>
  if (session) return <>
    <div className="account-bar"><span>已登录社区账号</span>
      <button type="button" onClick={() => void client.auth.signOut()}>退出登录</button></div>
    {children(session)}
  </>

  return <section className="auth-box" aria-label="社区账号登录">
    <a className="back-link" href="/community-works/">← 返回作品集</a>
    <h2>登录社区账号</h2>
    <p>投稿、举报和审核需要先验证邮箱。邮箱不会展示在作品页。</p>
    <label>邮箱<input type="email" autoComplete="email" value={email}
      onChange={event => setEmail(event.target.value.trim())} /></label>
    {sent && <label>邮件中的验证码<input type="text" inputMode="numeric" autoComplete="one-time-code"
      value={code} onChange={event => setCode(event.target.value.trim())} /></label>}
    <div className="auth-actions">
      <button type="button" disabled={busy || !email.includes('@')} onClick={() => {
        setBusy(true); setMessage('')
        void client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } }).then(({ error }) => {
          if (error) throw error
          setSent(true); setMessage('验证码已发送，请检查邮箱。')
        }).catch(() => setMessage('暂时无法发送验证码，请稍后重试。')).finally(() => setBusy(false))
      }}>{busy ? '请稍候…' : sent ? '重新发送验证码' : '发送验证码'}</button>
      {sent && <button type="button" disabled={busy || code.length < 6} onClick={() => {
        setBusy(true); setMessage('')
        void client.auth.verifyOtp({ email, token: code, type: 'email' }).then(({ error }) => {
          if (error) throw error
          setCode(''); setMessage('验证成功。')
        }).catch(() => setMessage('验证码无效或已过期。')).finally(() => setBusy(false))
      }}>验证并登录</button>}
    </div>
    {message && <p role="status">{message}</p>}
  </section>
}
