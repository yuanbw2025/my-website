import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { database, transition, owner, reviewer, submission, hash, slug } from './database-fixture.mjs'
const migration = readFileSync(new URL('../supabase/account-migrations/001_unified_account_access.sql', import.meta.url), 'utf8')
async function fixture() {
  const db = await database()
  // The account schema is owned by the platform repository. This is its narrow
  // integration contract; provider sessions are fixtures, not live Auth proof.
  await db.exec(`alter table auth.users add column email text default 'synthetic@example.test',
    add column email_confirmed_at timestamptz default now(), add column is_anonymous boolean default false,
    add column banned_until timestamptz, add column deleted_at timestamptz;
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default now(),not_after timestamptz);
    create schema sf_accounts;
    create table sf_accounts.profiles(uid uuid primary key,status text default 'active',credential_not_before timestamptz default '-infinity');
    create table sf_accounts.feature_grants(uid uuid,feature text,revoked_at timestamptz,expires_at timestamptz);
    insert into sf_accounts.profiles(uid) select id from auth.users;
    insert into sf_accounts.feature_grants(uid,feature) select id,'community.read' from auth.users;
    alter role service_role bypassrls;`)
  await db.exec(migration)
  return db
}
async function publish(db) {
  await transition(db, 'begin_review'); await transition(db, 'approve')
  await transition(db, 'publish', { kind: 'novel', title: 'Synthetic work', description: '', language: 'en', toc: { chapters: [{ title: 'Chapter' }] } })
}
test('cutover preserves moderated operations but removes every anonymous/table/old-function shortcut', async () => {
  const db = await fixture()
  try {
    await publish(db)
    await db.exec('set role service_role')
    assert.equal((await db.query('select count(*)::int as n from public.community_publications')).rows[0].n, 1)
    assert.ok((await db.query('select public.community_read_part($1,0,0,0) as part', [slug])).rows[0].part)
    const liked = (await db.query("select public.community_social_action($1,'like',$2,true) as result", [owner, slug])).rows[0].result
    assert.equal(liked.ok, true)
    await assert.rejects(db.query("select sf_community_internal.community_social_action($1,'like',$2,true)", [owner, slug]), /permission denied/)
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role;set role ${role}`)
      for (const query of ['select * from public.community_publications', 'select * from public.community_submissions',
        `select public.community_read_toc_page('${slug}',-1,0,10)`, `select public.community_read_comments('${slug}',0,10)`,
        `select public.community_read_part('${slug}',0,0,0)`]) await assert.rejects(db.query(query), /permission denied/)
    }
    await db.exec('reset role')
    assert.equal((await db.query('select owner_uid from public.community_submissions where id=$1', [submission])).rows[0].owner_uid, owner)
    const permissions = (await db.query(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('public','sf_community_internal') and p.proname like 'community_%'
      and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))`)).rows[0].n
    assert.equal(permissions, 0)
  } finally { await db.close() }
})
test('closing or banned actors cannot allocate, mutate social state, read private state or publish late worker results', async () => {
  const db = await fixture()
  try {
    await transition(db, 'begin_review'); await transition(db, 'approve')
    await db.query("update sf_accounts.profiles set status='closing' where uid=$1", [owner])
    for (const [query, params] of [
      ["select public.community_allocate_upload_session($1,$2,'novel',$3,100)", [owner, randomUUID(), hash]],
      ["select public.community_social_action($1,'claim',null,null,$2)", [owner, randomUUID()]],
      ["select public.community_social_private($1,'bookshelf',0)", [owner]],
      ["select public.community_file_comment($1,$2,$3,'Name','Synthetic comment')", [owner, slug, randomUUID()]],
      ["select public.community_owner_withdraw($1,$2,$3)", [owner, submission, hash]],
    ]) await assert.rejects(db.query(query, params), /account_access_denied/)
    await assert.rejects(transition(db, 'publish', { kind: 'novel', title: 'Synthetic work', description: '', language: 'en', toc: { chapters: [{ title: 'Chapter' }] } }), /account_access_denied/)
    assert.equal((await db.query('select count(*)::int as n from public.community_publications')).rows[0].n, 0)
    await db.query("update sf_accounts.profiles set status='active' where uid=$1", [owner])
    await transition(db, 'publish', { kind: 'novel', title: 'Synthetic work', description: '', language: 'en', toc: { chapters: [{ title: 'Chapter' }] } })
    const cid = (await db.query("select public.community_file_comment($1,$2,$3,'Name','Synthetic comment') as id", [owner, slug, randomUUID()])).rows[0].id
    await db.query("update sf_accounts.profiles set status='banned' where uid=$1", [owner])
    await assert.rejects(db.query("select public.community_review_comment($1,$2,'approve','reviewed_content','')", [reviewer, cid]), /account_access_denied/)
    assert.equal((await db.query('select status from public.community_comments where id=$1', [cid])).rows[0].status, 'pending')
  } finally { await db.close() }
})
test('legacy tokens require a live provider session newer than revocation and a current verified account grant', async () => {
  const db = await fixture()
  try {
    const sid = randomUUID()
    await db.query("insert into auth.sessions(id,user_id,created_at) values($1,$2,now()-interval '1 hour')", [sid, owner])
    const allowed = async () => (await db.query('select public.community_account_access($1,$2) as allowed', [owner, sid])).rows[0].allowed
    assert.equal(await allowed(), true)
    await db.query('update sf_accounts.profiles set credential_not_before=now() where uid=$1', [owner])
    assert.equal(await allowed(), false)
    await db.query("update auth.sessions set created_at=now()+interval '1 second' where id=$1", [sid])
    assert.equal(await allowed(), true)
    await db.query('update sf_accounts.feature_grants set revoked_at=now() where uid=$1', [owner])
    assert.equal(await allowed(), false)
    await db.query('update sf_accounts.feature_grants set revoked_at=null where uid=$1', [owner])
    await db.query('update auth.users set deleted_at=now() where id=$1', [owner])
    assert.equal(await allowed(), false)
    await db.exec('set role authenticated')
    await assert.rejects(allowed(), /permission denied/)
  } finally { await db.close() }
})
