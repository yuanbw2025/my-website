import { accountActor } from '../_lib/account-context.js'
import { response } from '../_lib/catalog.js'
import { privateCors } from '../_lib/cors.js'
import { settings, uidFromRequest } from '../_lib/reports.js'
import { readOwnRecords } from '../_lib/owner-read.js'

export default {
  async fetch(request) {
    const cors = privateCors(request, 'GET')
    if (cors.early) return cors.early
    const reply = (status, body) => cors.apply(response(status, body))
    if (request.method !== 'GET') return reply(405, { error: 'method_not_allowed' })
    const query = new URL(request.url).searchParams
    const id = query.get('id')
    const sessionId = query.get('sessionId')
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    if ((Boolean(id) === Boolean(sessionId)) || !uuid.test(id ?? sessionId ?? '')) {
      return reply(400, { error: 'invalid_submission_id' })
    }
    const config = settings()
    if (!config) return reply(503, { error: 'status_unavailable' })
    const authorization = request.headers.get('authorization')
    if (!accountActor(request) && (!authorization || !/^Bearer [A-Za-z0-9._-]{40,}$/.test(authorization))) {
      return reply(401, { error: 'authentication_required' })
    }
    try {
      const uid = await uidFromRequest(config, request, fetch)
      if (!uid) return reply(401, { error: 'authentication_required' })
      const rows = await readOwnRecords(config, 'submissions', uid, authorization, fetch,
        { field: id ? 'id' : 'upload_session_id', value: id ?? sessionId })
      if (!Array.isArray(rows) || rows.length > 1) return reply(502, { error: 'invalid_status_data' })
      if (!rows.length) return reply(404, { error: 'submission_not_found' })
      const row = rows[0]
      if (!uuid.test(row.id) || (id && row.id !== id) || typeof row.status !== 'string' ||
          !/^[0-9a-f]{64}$/.test(row.sha256 ?? '')) return reply(502, { error: 'invalid_status_data' })
      return reply(200, { submissionId: row.id, kind: row.kind, status: row.status,
        sha256: row.sha256, createdAt: row.created_at, updatedAt: row.updated_at })
    } catch { return reply(503, { error: 'status_unavailable' }) }
  },
}
