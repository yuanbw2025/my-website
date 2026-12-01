import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { unifiedDatabase } from './unified-account-fixture.mjs'
import { transition, owner, reviewer, reporter, submission, upload, hash, slug } from './database-fixture.mjs'
const sql = readFileSync(new URL('../supabase/account-migrations/003_closure_content_preparation.sql', import.meta.url), 'utf8')
async function fixture() {
  const db = await unifiedDatabase()
  await db.exec(`create role storyforge_accounts_closure_worker;
    create table sf_accounts.closures(id uuid primary key,uid uuid not null,
      phase text,state text,lease_id uuid,lease_until timestamptz,created_at timestamptz default now());`)
  await db.exec(sql)
  await db.exec(readFileSync(new URL('../supabase/account-migrations/004_closure_object_purge.sql', import.meta.url), 'utf8'))
  await db.exec(readFileSync(new URL('../supabase/account-migrations/005_closure_text_retention.sql', import.meta.url), 'utf8'))
  const request = randomUUID(), lease = randomUUID()
  const close = async () => {
    await db.query("update sf_accounts.profiles set status='closing' where uid=$1", [owner])
    await db.query("insert into sf_accounts.closures(id,uid,phase,state,lease_id,lease_until) values($1,$2,'community','running',$3,now()+interval '2 minutes')", [request,owner,lease])
    await db.exec('set role storyforge_accounts_closure_worker')
  }
  const prepare = async (id=request, lid=lease) => (await db.query('select sf_community_internal.prepare_closure_content($1,$2) as receipt',[id,lid])).rows[0].receipt
  return {db,request,lease,close,prepare}
}
async function publish(db) {
  await transition(db, 'begin_review');await transition(db, 'approve')
  await transition(db,'publish',{kind:'novel',title:'Synthetic closeout fixture',description:'',language:'en',toc:{chapters:[{title:'Chapter'}]}})
}
test('leased closure withdraws works and comments atomically, records exact retained objects and is repeat-safe',async()=>{
  const f=await fixture(), {db}=f
  try {
    await publish(db)
    const comment=async uid=>(await db.query("select public.community_file_comment($1,$2,$3,'Name','Synthetic private comment') as id",[uid,slug,randomUUID()])).rows[0].id
    const own=await comment(owner), other=await comment(reporter)
    for(const id of [own,other]) await db.query("select public.community_review_comment($1,$2,'approve','reviewed_content','')",[reviewer,id])
    const extra=randomUUID()
    await db.query("select public.community_allocate_upload_session($1,$2,'novel',$3,100)",[owner,extra,hash])
    await f.close()
    const receipt=await f.prepare()
    assert.equal(receipt.state,'prepared');assert.equal(receipt.submissions,1);assert.equal(receipt.comments,1);assert.equal(receipt.objects,2)
    assert.deepEqual(await f.prepare(),receipt)
    await assert.rejects(db.query('delete from sf_community_internal.closure_objects'),/permission denied/)
    await assert.rejects(db.query('select sf_community_internal.community_owner_withdraw($1,$2,$3)',[owner,submission,hash]),/permission denied/)
    await db.exec('reset role')
    assert.equal((await db.query('select status from public.community_submissions where id=$1',[submission])).rows[0].status,'withdrawn')
    assert.equal((await db.query('select status from public.community_publications where slug=$1',[slug])).rows[0].status,'taken_down')
    assert.equal((await db.query('select status from public.community_comments where id=$1',[own])).rows[0].status,'taken_down')
    assert.equal((await db.query('select status from public.community_comments where id=$1',[other])).rows[0].status,'approved')
    assert.equal((await db.query('select count(*)::int n from public.community_owner_events where submission_id=$1',[submission])).rows[0].n,1)
    const objects=(await db.query('select object_path,reason,purged_at,purge_after from sf_community_internal.closure_objects order by reason')).rows
    assert.equal(objects[0].object_path,`${owner}/${upload}/snapshot.json`);assert.equal(objects[0].reason,'moderation_retention')
    assert.equal(objects[1].reason,'upload_grace');assert.ok(objects.every(o=>o.purged_at===null))
    assert.ok(new Date(objects[0].purge_after)>new Date(objects[1].purge_after))
    assert.equal((await db.query('select body from public.community_comments where id=$1',[own])).rows[0].body,'Synthetic private comment')
    assert.equal((await db.query('select status from sf_accounts.profiles where uid=$1',[owner])).rows[0].status,'closing')
  } finally {await db.close()}
})
test('ordinary roles, incorrect request, expired lease, wrong phase and nonclosing account cannot prepare closeout',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close()
    await assert.rejects(f.prepare(randomUUID()),/closure_not_ready/)
    await assert.rejects(f.prepare(f.request,randomUUID()),/closure_not_ready/)
    for(const mutation of ["phase='identity'","lease_until=now()-interval '1 second'","state='pending'"]){
      await db.exec('reset role');await db.query(`update sf_accounts.closures set ${mutation} where id=$1`,[f.request])
      await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(f.prepare(),/closure_not_ready/)
      await db.exec('reset role');await db.query("update sf_accounts.closures set phase='community',state='running',lease_until=now()+interval '2 minutes' where id=$1",[f.request])
    }
    await db.query("update sf_accounts.profiles set status='active' where uid=$1",[owner]);await db.exec('set role storyforge_accounts_closure_worker')
    await assert.rejects(f.prepare(),/closure_not_ready/)
    for(const role of ['anon','authenticated','service_role']) {
      await db.exec(`reset role;set role ${role}`);await assert.rejects(f.prepare(),/permission denied/)
    }
    await db.exec('reset role')
    assert.equal((await db.query('select count(*)::int n from sf_community_internal.closure_content')).rows[0].n,0)
    assert.equal((await db.query('select status from public.community_submissions where id=$1',[submission])).rows[0].status,'submitted')
  } finally {await db.close()}
})
test('malformed historical object identity aborts without withdrawing unrelated or owned content',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    await db.query('update public.community_upload_sessions set object_path=$1 where id=$2',[`${owner}/${randomUUID()}/snapshot.json`,upload])
    await f.close();await assert.rejects(f.prepare(),/closure_object_path_invalid/)
    await db.exec('reset role')
    assert.equal((await db.query('select status from public.community_publications where slug=$1',[slug])).rows[0].status,'published')
    assert.equal((await db.query('select count(*)::int n from sf_community_internal.closure_objects')).rows[0].n,0)
  } finally {await db.close()}
})
test('reviewer accounts and historical retention anomalies require review without extending retention',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close();await db.exec('reset role')
    await db.query("insert into public.community_reviewers(uid,role,active) values($1,'reviewer',true)",[owner])
    await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(f.prepare(),/closure_reviewer_requires_review/)
    await db.exec('reset role');await db.query('update public.community_reviewers set active=false where uid=$1',[owner])
    await db.query("update public.community_upload_sessions set expires_at=now()+interval '3 days' where id=$1",[upload])
    await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(f.prepare(),/closure_upload_retention_review/)
    await db.exec('reset role');await db.query("update public.community_upload_sessions set expires_at=now()+interval '1 hour' where id=$1",[upload])
    await db.query("update sf_accounts.closures set created_at=now()-interval '181 days' where id=$1",[f.request])
    await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(f.prepare(),/closure_retention_review/)
    await db.exec('reset role');assert.equal((await db.query('select count(*)::int n from sf_community_internal.closure_content')).rows[0].n,0)
  } finally {await db.close()}
})

test('object purge waits for retention, fences leases and requires independent Storage absence',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close();await f.prepare()
    assert.equal((await db.query('select * from sf_community_internal.claim_closure_object()')).rows.length,0)
    await db.exec('reset role')
    // Only this synthetic database advances its deadline, never a real user's retention.
    await db.exec("update sf_community_internal.closure_objects set purge_after=now()-interval '1 second'")
    await db.query("update public.community_upload_sessions set expires_at=now()-interval '1 hour' where id=$1",[upload])
    await db.query("insert into storage.objects(bucket_id,name) values('community-intake',$1)",[`${owner}/${upload}/snapshot.json`])
    await db.exec('set role storyforge_accounts_closure_worker')
    const job=(await db.query('select * from sf_community_internal.claim_closure_object()')).rows[0]
    assert.equal(job.uid,owner);assert.equal(job.upload_id,upload)
    assert.equal((await db.query('select * from sf_community_internal.claim_closure_object()')).rows.length,0)
    const args=[f.request,upload,job.lease_id]
    const allowed=async()=> (await db.query('select sf_community_internal.closure_object_lease($1,$2,$3) as ok',args)).rows[0].ok
    const ack=async()=> (await db.query('select sf_community_internal.ack_closure_object($1,$2,$3) as ok',args)).rows[0].ok
    assert.equal(await allowed(),true)
    assert.equal(await ack(),false) // An HTTP success alone cannot erase this evidence.
    assert.equal((await db.query('select sf_community_internal.ack_closure_object($1,$2,$3) as ok',[f.request,upload,randomUUID()])).rows[0].ok,false)
    await db.exec('reset role')
    await db.exec("update sf_community_internal.closure_objects set lease_until=now()-interval '1 second'")
    await db.exec('set role storyforge_accounts_closure_worker')
    assert.equal(await allowed(),false);assert.equal(await ack(),false)
    const next=(await db.query('select * from sf_community_internal.claim_closure_object()')).rows[0]
    assert.notEqual(next.lease_id,job.lease_id)
    await db.query('select sf_community_internal.retry_closure_object($1,$2,$3)',args)
    assert.equal((await db.query('select lease_id from sf_community_internal.closure_objects')).rows[0].lease_id,next.lease_id)
    args[2]=next.lease_id
    await db.exec('reset role');await db.query("delete from storage.objects where bucket_id='community-intake' and name=$1",[job.object_path])
    await db.exec('set role storyforge_accounts_closure_worker')
    assert.equal(await ack(),true);assert.equal(await ack(),false)
    assert.equal((await db.query('select * from sf_community_internal.claim_closure_object()')).rows.length,0)
    await db.exec('reset role')
    assert.ok((await db.query('select purged_at from public.community_upload_sessions where id=$1',[upload])).rows[0].purged_at)
    assert.equal((await db.query('select status from sf_accounts.profiles where uid=$1',[owner])).rows[0].status,'closing')
  } finally {await db.close()}
})

test('purge rejects live uploads, wrong owner, malformed paths and nonclosed profiles; ordinary roles have no access',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close();await f.prepare();await db.exec('reset role')
    await db.exec("update sf_community_internal.closure_objects set purge_after=now()-interval '1 second'")
    await db.exec('set role storyforge_accounts_closure_worker')
    const job=(await db.query('select * from sf_community_internal.claim_closure_object()')).rows[0]
    const args=[f.request,upload,job.lease_id]
    const allowed=()=>db.query('select sf_community_internal.closure_object_lease($1,$2,$3) as ok',args)
    await assert.rejects(allowed(),/closure_object_not_safe/)
    await db.exec('reset role');await db.query("update public.community_upload_sessions set expires_at=now()-interval '1 hour',owner_uid=$1,object_path=$3 where id=$2",[reporter,upload,`${reporter}/${upload}/snapshot.json`])
    await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(allowed(),/closure_object_not_safe/)
    await db.exec('reset role');await db.query('update public.community_upload_sessions set owner_uid=$1,object_path=$3 where id=$2',[owner,upload,`${owner}/${upload}/snapshot.json`])
    await db.exec("update sf_community_internal.closure_objects set object_path='../snapshot.json'")
    await db.exec('set role storyforge_accounts_closure_worker');await assert.rejects(allowed(),/closure_object_not_safe/)
    await db.exec('reset role');await db.query("update sf_accounts.profiles set status='active' where uid=$1",[owner])
    await db.exec('set role storyforge_accounts_closure_worker');assert.equal((await allowed()).rows[0].ok,false)
    for(const role of ['anon','authenticated','service_role']) {
      await db.exec(`reset role;set role ${role}`)
      await assert.rejects(db.query('select * from sf_community_internal.claim_closure_object()'),/permission denied/)
      await assert.rejects(allowed(),/permission denied/)
      await assert.rejects(db.query('select sf_community_internal.ack_closure_object($1,$2,$3)',args),/permission denied/)
    }
  } finally {await db.close()}
})

async function expireTextFixture(f) {
  await f.db.exec('reset role')
  // Time travel affects this isolated fixture only.
  await f.db.query("update sf_community_internal.closure_content set prepared_at=now()-interval '181 days',retained_until=now()-interval '1 day' where request_id=$1",[f.request])
  await f.db.query("update sf_community_internal.closure_objects set purged_at=now() where request_id=$1",[f.request])
  await f.db.query("update public.community_upload_sessions set purged_at=now(),expires_at=now()-interval '1 day' where owner_uid=$1",[owner])
  await f.db.query("update sf_accounts.profiles set status='closed' where uid=$1",[owner])
  await f.db.query('update auth.users set deleted_at=now() where id=$1',[owner])
  await f.db.exec('set role storyforge_accounts_closure_worker')
}
async function purgeText(db) {
  return (await db.query('select sf_community_internal.purge_next_closure_text() as result')).rows[0].result
}
test('expired text is erased atomically while other authors, reply structure and flower ledger survive',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    const own=(await db.query("select public.community_file_comment($1,$2,$3,'Private name','Private body') as id",[owner,slug,randomUUID()])).rows[0].id
    const other=(await db.query("select public.community_file_comment($1,$2,$3,'Other name','Other body') as id",[reporter,slug,randomUUID()])).rows[0].id
    await db.query('update public.community_comments set parent_id=$1 where id=$2',[own,other])
    const before=(await db.query('select * from public.community_comments where id=$1',[other])).rows[0]
    await db.query("update public.community_automod_jobs set public_projection=$1 where submission_id=$2",[{title:'Private projection'},submission])
    await db.query("select public.community_social_action($1,'claim',null,null,$2,null,'{}')",[owner,randomUUID()])
    const ledger=(await db.query('select * from public.community_flower_ledger')).rows
    assert.equal(ledger.length,1)
    await f.close();await f.prepare();await expireTextFixture(f)
    const out=await purgeText(db);assert.equal(out.state,'done');assert.ok(out.processedRows>0)
    assert.equal(await purgeText(db),null)
    await db.exec('reset role')
    assert.deepEqual((await db.query('select display_name,body,anchor,status from public.community_comments where id=$1',[own])).rows[0],{display_name:'[removed]',body:'[removed]',anchor:null,status:'taken_down'})
    assert.deepEqual((await db.query('select * from public.community_comments where id=$1',[other])).rows[0],before)
    assert.deepEqual((await db.query('select * from public.community_flower_ledger')).rows,ledger)
    assert.equal((await db.query('select public_projection from public.community_automod_jobs where submission_id=$1',[submission])).rows[0].public_projection,null)
    assert.deepEqual((await db.query('select title,description,author_name,toc,status from public.community_publications where slug=$1',[slug])).rows[0],{title:'[removed]',description:'',author_name:'[removed]',toc:{},status:'taken_down'})
    assert.equal((await db.query('select public_pen_name from public.community_submissions where id=$1',[submission])).rows[0].public_pen_name,'[removed]')
    assert.equal((await db.query('select text_purge_state from sf_community_internal.closure_content')).rows[0].text_purge_state,'done')
    assert.equal((await db.query('select count(*)::int n from sf_community_internal.closure_text_authorizations')).rows[0].n,0)
  } finally {await db.close()}
})
test('retention, verified identity deletion and independently completed object purge are all required',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close();await f.prepare();assert.equal(await purgeText(db),null)
    await expireTextFixture(f)
    for(const mutation of ["update sf_accounts.profiles set status='closing'",'update auth.users set deleted_at=null',"update sf_community_internal.closure_objects set purged_at=null"]){
      await db.exec('reset role');await db.exec(mutation);await db.exec('set role storyforge_accounts_closure_worker');assert.equal(await purgeText(db),null);await expireTextFixture(f)
    }
    for(const role of ['anon','authenticated','service_role']){
      await db.exec(`reset role;set role ${role}`);await assert.rejects(purgeText(db),/permission denied/)
    }
    await db.exec('reset role');assert.equal((await db.query('select text_purged_at from sf_community_internal.closure_content')).rows[0].text_purged_at,null)
  } finally {await db.close()}
})
test('unresolved complaints create a durable blocked result without erasing evidence or moving the deadline',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    await db.query("select public.community_file_report($1,$2,'privacy','Private complaint evidence')",[reporter,slug])
    await f.close();await f.prepare();await expireTextFixture(f)
    const deadline=(await db.query('select retained_until from sf_community_internal.closure_content')).rows[0].retained_until
    assert.equal((await purgeText(db)).reason,'open_dispute');assert.equal(await purgeText(db),null)
    await db.exec('reset role')
    assert.equal((await db.query('select details from public.community_reports')).rows[0].details,'Private complaint evidence')
    assert.deepEqual((await db.query('select retained_until from sf_community_internal.closure_content')).rows[0].retained_until,deadline)
  } finally {await db.close()}
})
test('unexpected surviving Storage object blocks text purge; no standalone success receipt is accepted',async()=>{
  const f=await fixture(),{db}=f
  try {
    await f.close();await f.prepare();await expireTextFixture(f);await db.exec('reset role')
    await db.query("insert into storage.objects(bucket_id,name) values('community-intake',$1)",[`${owner}/${upload}/snapshot.json`])
    await db.exec('set role storyforge_accounts_closure_worker')
    assert.equal((await purgeText(db)).reason,'unsafe_content')
    await db.exec('reset role');assert.notEqual((await db.query('select public_pen_name from public.community_submissions where id=$1',[submission])).rows[0].public_pen_name,'[removed]')
  } finally {await db.close()}
})


test('publication identity stays immutable outside a fixed purge transaction; the worker cannot forge its authorization',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    const original=(await db.query('select toc from public.community_publications where slug=$1',[slug])).rows[0].toc
    await assert.rejects(db.query("update public.community_publications set toc='{}' where slug=$1",[slug]),/immutable_publication/)
    await f.close();await f.prepare();await expireTextFixture(f)
    await assert.rejects(db.query('insert into sf_community_internal.closure_text_authorizations values($1,txid_current())',[f.request]),/permission denied/)
    await assert.rejects(db.query("update public.community_publications set toc='{}' where slug=$1",[slug]),/permission denied/)
    await db.exec('reset role')
    await db.exec("set storyforge.closure_text_authorized='true'")
    await assert.rejects(db.query("update public.community_publications set title='[removed]',author_name='[removed]',description='',toc='{}' where slug=$1",[slug]),/immutable_publication/)
    assert.deepEqual((await db.query('select toc from public.community_publications where slug=$1',[slug])).rows[0].toc,original)
  }finally{await db.close()}
})

test('a late erasure failure rolls back earlier content updates and transaction authorization',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db);await f.close();await f.prepare();await expireTextFixture(f)
    await db.exec('reset role')
    const original=(await db.query('select title,author_name,description,toc from public.community_publications where slug=$1',[slug])).rows[0]
    await db.exec("create function public.fixture_reject_erasure() returns trigger language plpgsql as $$begin raise exception 'synthetic_late_failure';end$$;create trigger fixture_reject_erasure before update on public.community_submissions for each row execute function public.fixture_reject_erasure()")
    await db.exec('set role storyforge_accounts_closure_worker')
    await assert.rejects(purgeText(db),/synthetic_late_failure/)
    await db.exec('reset role')
    assert.deepEqual((await db.query('select title,author_name,description,toc from public.community_publications where slug=$1',[slug])).rows[0],original)
    assert.equal((await db.query('select count(*)::int n from sf_community_internal.closure_text_authorizations')).rows[0].n,0)
    assert.equal((await db.query('select text_purge_state from sf_community_internal.closure_content')).rows[0].text_purge_state,'pending')
    await db.exec('drop trigger fixture_reject_erasure on public.community_submissions;drop function public.fixture_reject_erasure();set role storyforge_accounts_closure_worker')
    assert.equal((await purgeText(db)).state,'done')
  }finally{await db.close()}
})
