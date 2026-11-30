import { unifiedAccountsRequired } from '../../shared/account-access.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const resources = Object.freeze({
  submissions: ['community_submissions', 'owner_uid', 'id,kind,status,sha256,created_at,updated_at'],
  appeals: ['community_appeals', 'owner_uid', 'id,submission_id,from_status,reason,status,reviewer_note,created_at,reviewed_at'],
  reports: ['community_reports', 'reporter_uid', 'id,reason_code,status,created_at,publication_id'],
})

/** uid must come from current server authentication. Never forward browser filters,
 * projections or an owner supplied in the query. Legacy mode additionally keeps RLS. */
export async function readOwnRecords(config, resource, uid, authorization, fetcher, lookup) {
  if (!uuid.test(uid) || !Object.hasOwn(resources, resource)) throw Error('invalid_owner_read')
  if (lookup && (resource !== 'submissions' || !['id', 'upload_session_id'].includes(lookup.field) || !uuid.test(lookup.value)))
    throw Error('invalid_owner_lookup')
  const [table, owner, select] = resources[resource]
  const url = new URL('/rest/v1/' + table, config.base)
  url.searchParams.set('select', select)
  url.searchParams.set(owner, 'eq.' + uid)
  url.searchParams.set('order', 'created_at.desc')
  url.searchParams.set('limit', lookup ? '1' : '50')
  if (lookup) url.searchParams.set(lookup.field, 'eq.' + lookup.value)
  const unified = unifiedAccountsRequired(process.env.COMMUNITY_ACCOUNTS_REQUIRED)
  if (unified && !config.secret) throw Error('owner_service_unavailable')
  const headers = { apikey: unified ? config.secret : config.publishable, Accept: 'application/json' }
  if (!unified) headers.Authorization = authorization
  const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw Error('owner_read_failed')
  const rows = await response.json()
  if (!Array.isArray(rows) || rows.length > (lookup ? 1 : 50)) throw Error('invalid_owner_data')
  return rows
}
