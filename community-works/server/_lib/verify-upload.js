import { isMissingUploadObject } from '../../shared/storage-errors.js';
import { validPublicSnapshotV1 } from '../../shared/public-snapshot.js';
const maxBytes = 32 * 1024 * 1024;
const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function answer(status, data) {
    return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}
async function adminJson(base, secret, path, options = {}, fetcher = fetch) {
    const result = await fetcher(new URL(path, base), {
        ...options,
        headers: { apikey: secret, 'Content-Type': 'application/json', ...(options.headers ?? {}) },
        signal: AbortSignal.timeout(10000),
    });
    if (!result.ok)
        throw new Error(`upstream_${result.status}`);
    return result.json();
}
async function readBounded(body, maximum) {
    if (!body)
        throw new Error('empty_body');
    const reader = body.getReader();
    const chunks = [];
    let length = 0;
    try {
        while (true) {
            const next = await reader.read();
            if (next.done)
                break;
            length += next.value.byteLength;
            if (length > maximum)
                throw new Error('body_too_large');
            chunks.push(next.value);
        }
    }
    finally {
        await reader.cancel().catch(() => { });
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
export async function verifyUpload(request, config, ownerUid, fetcher = fetch) {
    if (!uuid.test(ownerUid))
        return answer(401, { error: 'authentication_required' });
    const readAdmin = (base, secret, path, options = {}) => adminJson(base, secret, path, options, fetcher);
    if (Number(request.headers.get('content-length') ?? 0) > 4096)
        return answer(413, { error: 'request_too_large' });
    let input;
    try {
        input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(request.body, 4096)));
    }
    catch {
        return answer(400, { error: 'invalid_request' });
    }
    if (!input || !uuid.test(String(input.sessionId ?? '')) || input.rightsConfirmed !== true ||
        !['all-rights-reserved', 'cc-by-4.0'].includes(String(input.license ?? '')) ||
        typeof input.publicPenName !== 'string' || !input.publicPenName.trim() || input.publicPenName.length > 120) {
        return answer(400, { error: 'rights_confirmation_required' });
    }
    try {
        const sessionId = String(input.sessionId);
        const rows = await readAdmin(config.base, config.secret, `/rest/v1/community_upload_sessions?select=id,owner_uid,kind,object_path,sha256,byte_length,status,expires_at&id=eq.${sessionId}&owner_uid=eq.${ownerUid}&limit=1`);
        const session = Array.isArray(rows) ? rows[0] : null;
        if (!session)
            return answer(404, { error: 'session_not_found' });
        const existing = await readAdmin(config.base, config.secret, `/rest/v1/community_submissions?select=id,status,sha256&upload_session_id=eq.${sessionId}&owner_uid=eq.${ownerUid}&limit=1`);
        if (Array.isArray(existing) && existing.length) {
            return answer(200, { submissionId: existing[0].id, status: existing[0].status });
        }
        if (session.status !== 'created' || typeof session.byte_length !== 'number' ||
            session.byte_length < 1 || session.byte_length > maxBytes ||
            Date.parse(String(session.expires_at)) + 86400000 < Date.now()) {
            return answer(409, { error: 'session_not_usable' });
        }
        const objectPath = String(session.object_path);
        if (!objectPath.startsWith(`${ownerUid}/`) || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/snapshot\.json$/.test(objectPath)) {
            return answer(409, { error: 'session_not_usable' });
        }
        const storage = await fetcher(new URL(`/storage/v1/object/authenticated/community-intake/${objectPath}`, config.base), {
            headers: { apikey: config.secret }, signal: AbortSignal.timeout(30000),
        });
        if (!storage.ok) {
            let error = null;
            if (storage.status === 400) {
                try {
                    error = JSON.parse(new TextDecoder().decode(await readBounded(storage.body, 4096)));
                }
                catch { /* fail closed below */ }
            }
            if (isMissingUploadObject(storage.status, error))
                return answer(409, { error: 'upload_not_complete' });
            throw new Error('storage_unavailable');
        }
        const bytes = await readBounded(storage.body, maxBytes);
        if (bytes.byteLength !== session.byte_length || bytes.byteLength > maxBytes) {
            return answer(422, { error: 'snapshot_length_mismatch' });
        }
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), part => part.toString(16).padStart(2, '0')).join('');
        if (digest !== session.sha256)
            return answer(422, { error: 'snapshot_hash_mismatch' });
        let snapshot;
        try {
            snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        }
        catch {
            return answer(422, { error: 'invalid_snapshot_json' });
        }
        if (!validPublicSnapshotV1(snapshot) || snapshot.kind !== session.kind) {
            return answer(422, { error: 'invalid_public_snapshot' });
        }
        const inserted = await readAdmin(config.base, config.secret, '/rest/v1/community_submissions', {
            method: 'POST',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
                owner_uid: ownerUid, upload_session_id: sessionId, kind: session.kind,
                object_path: objectPath, sha256: session.sha256, byte_length: session.byte_length,
                public_pen_name: input.publicPenName.trim(), license: input.license,
                rights_statement_version: 1, status: 'submitted',
            }),
        });
        if (!Array.isArray(inserted) || inserted.length !== 1)
            throw new Error('submission_insert_failed');
        await readAdmin(config.base, config.secret, `/rest/v1/community_upload_sessions?id=eq.${sessionId}&owner_uid=eq.${ownerUid}`, {
            method: 'PATCH', headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ status: 'verified' }),
        });
        return answer(201, { submissionId: inserted[0].id, status: 'submitted' });
    }
    catch {
        return answer(503, { error: 'submission_unavailable' });
    }
}
