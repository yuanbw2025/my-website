import appealDecision from '../community-works/server/v1/appeal-decision.js'
import appeals from '../community-works/server/v1/appeals.js'
import cleanup from '../community-works/server/v1/cleanup.js'
import commentDecision from '../community-works/server/v1/comment-decision.js'
import commentReportDecision from '../community-works/server/v1/comment-report-decision.js'
import commentReports from '../community-works/server/v1/comment-reports.js'
import comments from '../community-works/server/v1/comments.js'
import mySubmissions from '../community-works/server/v1/my-submissions.js'
import publicationPart from '../community-works/server/v1/publication-part.js'
import publicationToc from '../community-works/server/v1/publication-toc.js'
import publication from '../community-works/server/v1/publication.js'
import publications from '../community-works/server/v1/publications.js'
import reportDecision from '../community-works/server/v1/report-decision.js'
import reports from '../community-works/server/v1/reports.js'
import review from '../community-works/server/v1/review.js'
import submissionAction from '../community-works/server/v1/submission-action.js'
import submissionStatus from '../community-works/server/v1/submission-status.js'
import submissions from '../community-works/server/v1/submissions.js'
import uploadSessions from '../community-works/server/v1/upload-sessions.js'
import social from '../community-works/server/v1/social.js'
import conversation from '../community-works/server/v1/conversation.js'
import automoderation from '../community-works/server/v1/automoderation.js'
import operations from '../community-works/server/v1/operations.js'
import { accountActor, withAccountActor } from '../community-works/server/_lib/account-context.js'
import { settings, uidFromToken } from '../community-works/server/_lib/reports.js'
import { unifiedAccountsRequired } from '../community-works/shared/account-access.js'

/** Native ESM entry; each handler retains its own auth and CORS guard. */
const routes = Object.freeze({
  'appeal-decision': appealDecision,
  appeals,
  cleanup,
  'comment-decision': commentDecision,
  'comment-report-decision': commentReportDecision,
  'comment-reports': commentReports,
  comments,
  'my-submissions': mySubmissions,
  'publication-part': publicationPart,
  'publication-toc': publicationToc,
  publication,
  publications,
  'report-decision': reportDecision,
  reports,
  review,
  automoderation,
  operations,
  'submission-action': submissionAction,
  'submission-status': submissionStatus,
  submissions,
  'upload-sessions': uploadSessions,
  social,
  conversation,
})

const application = {
  async fetch(request) {
    const url = new URL(request.url)
    const route = url.searchParams.get('route')
    if (!route || url.searchParams.getAll('route').length !== 1 || !Object.hasOwn(routes, route)) {
      return Response.json({ error: 'not_found' }, { status: 404 })
    }
    try {
      if (!unifiedAccountsRequired(process.env.COMMUNITY_ACCOUNTS_REQUIRED)) return routes[route].fetch(request)
      // These routes retain their own online management/reviewer/cron checks.
      // An ordinary account context is never sufficient to enter a review queue.
      const operational = ['review', 'automoderation', 'operations', 'cleanup', 'appeal-decision',
        'comment-decision', 'comment-report-decision', 'report-decision'].includes(route) ||
        (['appeals', 'comments', 'comment-reports', 'reports'].includes(route) && url.searchParams.get('scope') === 'queue')
      if (request.method === 'OPTIONS' || operational || accountActor(request)) return routes[route].fetch(request)
      const config = settings()
      if (!config) throw Error('account_configuration_unavailable')
      // Compatibility for existing clients: exact provider token is verified and
      // current account/session authority checked; no browser-supplied UID is trusted.
      const uid = await uidFromToken(config, request.headers.get('authorization'), fetch)
      if (!uid) return Response.json({ error: 'authentication_required' }, { status: 401,
        headers: { 'Cache-Control': 'private, no-store' } })
      return withAccountActor(request, uid, () => routes[route].fetch(request))
    } catch {
      return Response.json({ error: 'account_unavailable' }, { status: 503,
        headers: { 'Cache-Control': 'private, no-store' } })
    }
  },
}
export default application

/** Build-time composition entry used only by the authoritative website gateway.
 * Not an HTTP identity endpoint; exporting it does not add a Vercel route. */
export async function fetchWithAccount(request, verifiedUid) {
  if (!unifiedAccountsRequired(process.env.COMMUNITY_ACCOUNTS_REQUIRED)) throw Error('account_gateway_not_enabled')
  return withAccountActor(request, verifiedUid, () => application.fetch(request))
}
