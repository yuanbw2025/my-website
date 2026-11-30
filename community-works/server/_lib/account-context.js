// Server-local identity handoff from the account gateway. No HTTP header, query,
// JSON field, browser session object or opaque bearer is interpreted as this context.
const actors = new WeakMap()
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function accountActor(request) { return actors.get(request) ?? null }

/** Only call after the authoritative gateway has checked session, grant and CSRF.
 * The callback must finish before the Request may be reused; context never persists. */
export async function withAccountActor(request, uid, run) {
  if (!(request instanceof Request) || !uuid.test(uid) || actors.has(request)) throw Error('invalid_account_context')
  actors.set(request, uid)
  try { return await run(request) } finally { actors.delete(request) }
}
