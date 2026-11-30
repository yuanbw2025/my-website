import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { database, owner, hash } from './database-fixture.mjs'
const migration = readFileSync(new URL('../supabase/account-migrations/002_submission_usage.sql', import.meta.url), 'utf8')
test('successful intake records one owner usage event in the same transaction; failed writes and replay cannot increase it', async () => {
  const db = await database()
  try {
    await db.exec(`create schema sf_community_internal; create schema sf_accounts;
      create table sf_accounts.usage_events(id uuid primary key,uid uuid,kind text,module text,site text,occurred_at timestamptz);
      create table sf_accounts.usage_daily(uid uuid,day date,module text,submitted boolean,primary key(uid,day,module));
      create table sf_accounts.usage_cohorts(uid uuid primary key,first_day date);`)
    await db.exec(migration)
    const id = randomUUID(), upload = randomUUID()
    await db.query(`insert into public.community_upload_sessions(id,owner_uid,idempotency_key,kind,object_path,sha256,byte_length,expires_at)
      values($1,$2,$1,'novel',$3,$4,100,now()+interval '1 hour')`, [upload,owner,`${owner}/${upload}/snapshot.json`,hash])
    const insert = () => db.query(`insert into public.community_submissions(id,owner_uid,upload_session_id,kind,object_path,sha256,byte_length,public_pen_name,license,rights_statement_version)
      values($1,$2,$3,'novel',$4,$5,100,'Synthetic','all-rights-reserved',1)`, [id,owner,upload,`${owner}/${upload}/snapshot.json`,hash])
    await db.exec('begin'); await insert(); await db.exec('rollback')
    assert.deepEqual((await db.query('select * from sf_accounts.usage_events')).rows, [])
    await insert(); await assert.rejects(insert(), /duplicate key/)
    const events = (await db.query('select id,uid,kind,module,site from sf_accounts.usage_events')).rows
    assert.deepEqual(events, [{id,uid:owner,kind:'submission_created',module:'community',site:'unknown'}])
    await db.query("update public.community_submissions set status='withdrawn' where id=$1", [id])
    assert.equal((await db.query('select count(*)::int as n from sf_accounts.usage_events')).rows[0].n, 1)
    assert.deepEqual((await db.query('select uid,module,submitted from sf_accounts.usage_daily')).rows, [{uid:owner,module:'community',submitted:true}])
    await db.exec('set role service_role')
    await assert.rejects(db.query('select sf_community_internal.record_submission_usage()'), /permission denied/)
  } finally { await db.close() }
})
