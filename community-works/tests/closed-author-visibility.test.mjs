import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { unifiedDatabase } from './unified-account-fixture.mjs'
import { transition, owner, reviewer, reporter, slug } from './database-fixture.mjs'

const migration=readFileSync(new URL('../supabase/account-migrations/007_closed_author_visibility.sql',import.meta.url),'utf8')
test('old published rows cannot expose a closing, closed, deleted or missing author through catalog and reader RPCs',async()=>{
 const db=await unifiedDatabase()
 try {
  await transition(db,'begin_review');await transition(db,'approve')
  await transition(db,'publish',{kind:'novel',title:'Synthetic restored work',description:'',language:'en',toc:{chapters:[{title:'Chapter'}]}})
  const original=(await db.query('select to_jsonb(p) row from public.community_publications p')).rows
  await db.exec(migration)
  async function visible(){
   await db.exec('set role service_role')
   try {
    return {
     catalog:(await db.query("select * from public.community_account_publications where status='published'")).rows.length,
     part:(await db.query('select public.community_read_part($1,0,0,0) result',[slug])).rows[0].result,
     toc:(await db.query('select public.community_read_toc_page($1,-1,0,100) result',[slug])).rows[0].result,
     comments:(await db.query('select public.community_read_comments($1,0,50) result',[slug])).rows[0].result,
    }
   } finally {await db.exec('reset role')}
  }
  const normal=await visible();assert.equal(normal.catalog,1);assert.ok(normal.part);assert.ok(normal.toc)
  // Account banning does not silently replace the independent work moderation decision.
  await db.query("update sf_accounts.profiles set status='banned' where uid=$1",[owner])
  assert.deepEqual(await visible(),normal)
  for(const state of ['closing','closed']){
   await db.query('update sf_accounts.profiles set status=$1 where uid=$2',[state,owner])
   assert.deepEqual(await visible(),{catalog:0,part:null,toc:null,comments:[]})
  }
  await db.query("update sf_accounts.profiles set status='active' where uid=$1",[owner])
  await db.query('update auth.users set deleted_at=now() where id=$1',[owner])
  assert.equal((await visible()).catalog,0)
  await db.query('update auth.users set deleted_at=null where id=$1',[owner])
  await db.query('delete from sf_accounts.profiles where uid=$1',[owner])
  assert.equal((await visible()).part,null)
  assert.deepEqual((await db.query('select to_jsonb(p) row from public.community_publications p')).rows,original)
 }finally{await db.close()}
})
test('ordinary roles cannot read projections and service credentials cannot bypass actor wrappers',async()=>{
 const db=await unifiedDatabase()
 try{
  await db.exec(migration)
  for(const role of ['anon','authenticated']){
   await db.exec(`set role ${role}`)
   await assert.rejects(db.query('select * from public.community_account_publications'),/permission denied/)
   await assert.rejects(db.query('select public.community_read_part($1,0,0,0)',[slug]),/permission denied/)
   await db.exec('reset role')
  }
  await db.exec('set role service_role')
  await assert.rejects(db.query('select sf_community_internal.community_social_state($1,null)',[slug]),/permission denied/)
 }finally{await db.close()}
})

test('social reads hide closed work metadata and closed comment threads while preserving private shelf and wallet records',async()=>{
 const db=await unifiedDatabase()
 try {
  await db.exec(migration)
  await transition(db,'begin_review');await transition(db,'approve')
  await transition(db,'publish',{kind:'novel',title:'Synthetic restored work',description:'',language:'en',toc:{chapters:[{title:'Chapter'}]}})
  const rpc=async(q,args=[])=>(await db.query(q,args)).rows[0].result
  const social=async action=>rpc("select public.community_social_action($1,$2,$3,true,$4,1) result",[reporter,action,slug,randomUUID()])
  assert.equal((await social('save')).ok,true)
  assert.equal((await social('claim')).ok,true)
  assert.equal((await social('gift')).ok,true)
  const rootResult=await rpc("select public.community_file_comment_v2($1,$2,$3,'Reader','Synthetic root',null,null) result",[reporter,slug,randomUUID()])
  const root=rootResult.commentId
  await db.query("select public.community_review_comment($1,$2,'approve','reviewed_content','')",[reviewer,root])
  const replyResult=await rpc("select public.community_file_comment_v2($1,$2,$3,'Author','Synthetic reply',null,$4) result",[owner,slug,randomUUID(),root])
  await db.query("select public.community_review_comment($1,$2,'approve','reviewed_content','')",[reviewer,replyResult.commentId])
  const conversation=async parent=>rpc("select public.community_conversation($1,$2,'{}',$3,0) result",[slug,reviewer,parent])
  assert.equal((await conversation(null)).items.length,1)
  assert.equal((await conversation(root)).items.length,1)
  await db.query("update sf_accounts.profiles set status='closed' where uid=$1",[reporter])
  assert.equal((await conversation(null)).items.length,0)
  assert.equal((await conversation(root)).items.length,0)
  await db.query("update sf_accounts.profiles set status='active' where uid=$1",[reporter])
  assert.equal((await conversation(root)).items.length,1)
  const privateRead=async scope=>rpc('select public.community_social_private($1,$2,0) result',[reporter,scope])
  const shelf=await privateRead('shelf'),wallet=await privateRead('wallet')
  assert.equal(shelf.items[0].title,'Synthetic restored work')
  assert.ok(wallet.items.some(i=>i.slug===slug))
  await db.query("update sf_accounts.profiles set status='closed' where uid=$1",[owner])
  const hidden=await privateRead('shelf'),hiddenWallet=await privateRead('wallet'),notices=await privateRead('notifications')
  assert.equal(hidden.items.length,shelf.items.length)
  assert.equal(hidden.items[0].slug,null);assert.equal(hidden.items[0].resumeSlug,null)
  assert.equal(hiddenWallet.items.length,wallet.items.length);assert.equal(hiddenWallet.balance,wallet.balance)
  assert.ok(hiddenWallet.items.every(i=>i.slug===null))
  for(const result of [hidden,hiddenWallet,notices,await conversation(null)])assert.equal(JSON.stringify(result).includes('Synthetic restored work'),false)
  assert.ok((await social('like')).error)
  assert.equal((await rpc("select public.community_file_comment_v2($1,$2,$3,'Reader','Hidden target',null,null) result",[reporter,slug,randomUUID()])).error,'work_not_available')
 }finally{await db.close()}
})
