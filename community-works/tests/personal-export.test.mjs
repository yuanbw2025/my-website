import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { unifiedDatabase } from './unified-account-fixture.mjs'
import { owner, reporter, reviewer, submission, upload, slug, hash, transition } from './database-fixture.mjs'

async function fixture() {
  const db=await unifiedDatabase(), id=randomUUID(), family=randomUUID(), binding='b'.repeat(64)
  // Platform-owned contract. No synthetic proof is exposed by the public site.
  await db.exec(`create role storyforge_accounts_runtime;
    alter table sf_accounts.profiles add column version bigint default 0, add column session_version bigint default 0;
    create table sf_accounts.session_families(id uuid primary key,uid uuid,session_version bigint default 0,
      revoked_at timestamptz,absolute_expires_at timestamptz default now()+interval '1 day',idle_expires_at timestamptz default now()+interval '1 day');
    create table sf_accounts.site_sessions(token_hash text primary key,family_id uuid,client_id text,revoked_at timestamptz);
    create table sf_accounts.sensitive_actions(id uuid primary key,uid uuid,purpose text,stage text,binding_hash text,
      profile_version bigint default 0,expires_at timestamptz default now()+interval '5 minutes');
    create table sf_accounts.export_receipts(id uuid primary key,uid uuid,scope text,status text);`)
  await db.query('insert into sf_accounts.session_families(id,uid) values($1,$2)',[family,owner])
  await db.query("insert into sf_accounts.site_sessions(token_hash,family_id,client_id) values($1,$2,'center')",[binding,family])
  await db.query("insert into sf_accounts.sensitive_actions(id,uid,purpose,stage,binding_hash) values($1,$2,'export','consumed',$3)",[id,owner,binding])
  await db.query("insert into sf_accounts.export_receipts values($1,$2,'account-v1','generated')",[id,owner])
  await db.exec(readFileSync(new URL('../supabase/account-migrations/006_personal_export_records.sql',import.meta.url),'utf8'))
  const read=async(request=id,secret=binding,center='center')=>(await db.query('select sf_community_internal.export_personal_records($1,$2,$3) as value',[request,secret,center])).rows[0].value
  return {db,id,family,binding,read}
}
async function publish(db) {
  await transition(db,'begin_review');await transition(db,'approve')
  await transition(db,'publish',{kind:'novel',title:'Synthetic export fixture',description:'Synthetic public summary',language:'en',toc:{chapters:[{title:'Chapter'}]}})
}

test('personal export covers owned records and exact object manifest without other authors or internal review data',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    await db.query("update public.community_moderation_events set private_note='INTERNAL_REVIEW_PRIVATE'")
    for(const [uid,name,body] of [[owner,'My pen','MY_COMMENT'],[reporter,'Other author','OTHER_COMMENT_PRIVATE']])
      await db.query('select public.community_file_comment($1,$2,$3,$4,$5)',[uid,slug,randomUUID(),name,body])
    await db.query("select public.community_file_report($1,$2,'privacy','OTHER_REPORT_PRIVATE')",[reporter,slug])
    await db.query("select public.community_file_report($1,$2,'other','MY_REPORT')",[owner,slug])
    await db.query("select public.community_social_action($1,'claim',null,null,$2,null,'{}')",[owner,randomUUID()])
    await db.query("select public.community_social_action($1,'like',$2,true,null,null,'{}')",[owner,slug])
    await db.exec('set role storyforge_accounts_runtime')
    const out=await f.read()
    assert.equal(out.state,'ready');assert.equal(out.userId,owner);assert.equal(out.requestId,f.id)
    assert.equal(out.archiveComplete,false)
    assert.equal(Object.keys(out.records).length,17)
    assert.equal(out.records.submissions[0].id,submission)
    assert.equal(out.records.publications[0].title,'Synthetic export fixture')
    assert.equal(out.records.comments.length,1);assert.equal(out.records.comments[0].body,'MY_COMMENT')
    assert.equal(out.records.reports.length,1);assert.equal(out.records.reports[0].details,'MY_REPORT')
    assert.equal(out.records.flowerLedger.length,1);assert.equal(out.records.likes.length,1)
    assert.deepEqual(out.objects,[{uploadId:upload,submissionId:submission,path:`${owner}/${upload}/snapshot.json`,sha256:hash,bytes:100,availability:'required'}])
    const encoded=JSON.stringify(out)
    for(const excluded of ['INTERNAL_REVIEW_PRIVATE','OTHER_COMMENT_PRIVATE','OTHER_REPORT_PRIVATE',f.binding,'binding_hash','private_note','refresh_token']) assert.ok(!encoded.includes(excluded))
    await assert.rejects(db.query('select * from public.community_submissions'),/permission denied/)
    await assert.rejects(db.query('select sf_community_internal.community_owner_withdraw($1,$2,$3)',[owner,submission,hash]),/permission denied/)
  }finally{await db.close()}
})

test('export requires the same proof, browser, center and owner; ordinary database roles cannot call it',async()=>{
  const f=await fixture(),{db}=f
  try {
    assert.equal(await f.read(randomUUID()),null)
    assert.equal(await f.read(f.id,'a'.repeat(64)),null)
    assert.equal(await f.read(f.id,f.binding,'another-center'),null)
    await db.query('update sf_accounts.session_families set uid=$1',[reporter]);assert.equal(await f.read(),null)
    await db.query('update sf_accounts.session_families set uid=$1',[owner])
    for(const role of ['anon','authenticated','service_role']) {
      await db.exec(`set role ${role}`);await assert.rejects(f.read(),/permission denied/);await db.exec('reset role')
    }
    await db.exec('set role storyforge_accounts_runtime');assert.equal((await f.read()).state,'ready')
  }finally{await db.close()}
})

test('expired proofs, changed profile versions, closed accounts, revoked sessions and deleted identities never yield export data',async()=>{
  const f=await fixture(),{db}=f
  try {
    const cases=[
      ["update sf_accounts.sensitive_actions set stage='verified'","update sf_accounts.sensitive_actions set stage='consumed'"],
      ["update sf_accounts.sensitive_actions set purpose='closure'","update sf_accounts.sensitive_actions set purpose='export'"],
      ["update sf_accounts.sensitive_actions set expires_at=now()-interval '1 second'","update sf_accounts.sensitive_actions set expires_at=now()+interval '5 minutes'"],
      ["update sf_accounts.export_receipts set status='too_large'","update sf_accounts.export_receipts set status='generated'"],
      ["update sf_accounts.profiles set version=1","update sf_accounts.profiles set version=0"],
      ["update sf_accounts.profiles set session_version=1","update sf_accounts.profiles set session_version=0"],
      ["update sf_accounts.profiles set status='closing'","update sf_accounts.profiles set status='active'"],
      ["update sf_accounts.site_sessions set revoked_at=now()","update sf_accounts.site_sessions set revoked_at=null"],
      ["update sf_accounts.session_families set revoked_at=now()","update sf_accounts.session_families set revoked_at=null"],
      ["update sf_accounts.session_families set idle_expires_at=now()-interval '1 second'","update sf_accounts.session_families set idle_expires_at=now()+interval '1 day'"],
      ["update auth.users set deleted_at=now()","update auth.users set deleted_at=null"],
      ["update auth.users set banned_until=now()+interval '1 day'","update auth.users set banned_until=null"],
    ]
    for(const [bad,restore] of cases){await db.exec(bad);assert.equal(await f.read(),null,bad);await db.exec(restore)}
    assert.equal((await f.read()).state,'ready')
  }finally{await db.close()}
})

test('malformed object ownership or revision prevents a partial export; purged objects are explicit',async()=>{
  const f=await fixture(),{db}=f
  try {
    await db.query('update public.community_upload_sessions set object_path=$1 where id=$2',[`${owner}/${randomUUID()}/snapshot.json`,upload])
    await assert.rejects(f.read(),/export_object_identity_invalid/)
    await db.query('update public.community_upload_sessions set object_path=$1,sha256=$3 where id=$2',[`${owner}/${upload}/snapshot.json`,upload,'c'.repeat(64)])
    await assert.rejects(f.read(),/export_object_identity_invalid/)
    await db.query('update public.community_upload_sessions set sha256=$1,purged_at=now() where id=$2',[hash,upload])
    assert.equal((await f.read()).objects[0].availability,'purged')
  }finally{await db.close()}
})

test('record and byte bounds fail explicitly instead of silently truncating the export',async()=>{
  const f=await fixture(),{db}=f
  try {
    await db.query(`insert into public.community_flower_ledger(actor_uid,idempotency_key,kind,amount,balance_after,claim_day)
      select $1,gen_random_uuid(),'claim',3,3,current_date-n from generate_series(1,10001) n`,[owner])
    assert.deepEqual(await f.read(),{state:'too_large'})
  }finally{await db.close()}
})

test('large metadata below the record bound still returns no partial document',async()=>{
  const f=await fixture(),{db}=f
  try {
    await publish(db)
    await db.query(`insert into public.community_comments(publication_id,author_uid,idempotency_key,display_name,body)
      select p.id,$1,gen_random_uuid(),'Synthetic',repeat('x',1200) from public.community_publications p cross join generate_series(1,1800) n where slug=$2`,[owner,slug])
    assert.deepEqual(await f.read(),{state:'too_large'})
  }finally{await db.close()}
})
