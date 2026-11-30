-- Internal component of a personal export. Not a public RPC or a full archive.
-- Identity comes from an already-consumed, browser-bound account export proof.
begin;
do $$ begin
  if to_regclass('sf_accounts.export_receipts') is null then
    raise exception 'account_export_migration_required';
  end if;
end $$;

create function sf_community_internal.export_personal_records(p_request uuid,p_binding text,p_center text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_uid uuid; part record; items jsonb; result jsonb:='{}'::jsonb; objects jsonb;
begin
  select p.uid into v_uid from sf_accounts.export_receipts e
    join sf_accounts.sensitive_actions a on a.id=e.id and a.uid=e.uid
    join sf_accounts.site_sessions s on s.token_hash=a.binding_hash
    join sf_accounts.session_families f on f.id=s.family_id and f.uid=e.uid
    join sf_accounts.profiles p on p.uid=e.uid join auth.users u on u.id=p.uid
    where e.id=p_request and e.scope='account-v1' and e.status='generated'
      and a.purpose='export' and a.stage='consumed' and a.expires_at>now()
      and a.profile_version=p.version and a.binding_hash=p_binding
      and s.client_id=p_center and s.revoked_at is null and f.revoked_at is null
      and f.absolute_expires_at>now() and f.idle_expires_at>now()
      and f.session_version=p.session_version and p.status='active'
      and u.deleted_at is null and u.email_confirmed_at is not null
      and coalesce(u.email,'')<>'' and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=now())
    for update of p,f;
  if not found then return null; end if;

  -- All identifiers, projections and predicates below are fixed source text.
  -- No browser-supplied uid, table, filter or column can enter this query.
  for part in select * from (values
    ('submissions','community_submissions','owner_uid=$1','id,upload_session_id,kind,sha256,byte_length,public_pen_name,license,rights_statement_version,status,created_at,updated_at','created_at,id'),
    ('uploads','community_upload_sessions','owner_uid=$1','id,kind,sha256,byte_length,status,created_at,expires_at,purged_at','created_at,id'),
    ('works','community_works','owner_uid=$1','id,kind,current_publication_id,created_at','created_at,id'),
    ('publications','community_publications','submission_id in(select id from public.community_submissions where owner_uid=$1)','id,submission_id,community_work_id,slug,kind,title,description,author_name,language,status,approved_revision_sha256,toc,is_current,published_at,updated_at','id'),
    ('workLinks','community_submission_works','chosen_by=$1','submission_id,work_id,chosen_at','chosen_at,submission_id'),
    ('comments','community_comments','author_uid=$1','id,publication_id,parent_id,display_name,body,anchor,status,created_at,reviewed_at','created_at,id'),
    ('appeals','community_appeals','owner_uid=$1','id,submission_id,revision_sha256,from_status,reason,status,reviewer_note,created_at,reviewed_at','created_at,id'),
    ('reports','community_reports','reporter_uid=$1','id,publication_id,reason_code,details,status,created_at,updated_at','created_at,id'),
    ('commentReports','community_comment_reports','reporter_uid=$1','id,comment_id,reason_code,details,status,created_at,updated_at','created_at,id'),
    ('withdrawals','community_owner_events','actor_uid=$1','id,submission_id,action,revision_sha256,created_at','created_at,id'),
    ('likes','community_likes','actor_uid=$1','work_id,created_at','created_at,work_id'),
    ('bookshelf','community_bookshelf','actor_uid=$1','work_id,following,created_at','created_at,work_id'),
    ('readingProgress','community_reading_progress','actor_uid=$1','work_id,publication_id,section_index,entry_index,block_index,updated_at','updated_at,work_id'),
    ('blocks','community_blocks','actor_uid=$1','id,blocked_uid,display_name,created_at','created_at,id'),
    ('flowerWallet','community_flower_wallets','actor_uid=$1','balance','actor_uid'),
    ('flowerLedger','community_flower_ledger','actor_uid=$1','id,idempotency_key,kind,amount,balance_after,claim_day,work_id,created_at','created_at,id'),
    ('notifications','community_notifications','recipient_uid=$1','id,kind,publication_id,comment_id,quantity,read_at,created_at','created_at,id')
  ) as sections(name,relation,predicate,projection,ordering) loop
    execute format('select coalesce(jsonb_agg(row_data),''[]''::jsonb) from (select %s from public.%I where %s order by %s limit 10001) row_data',
      part.projection,part.relation,part.predicate,part.ordering) into items using v_uid;
    if jsonb_array_length(items)>10000 then return jsonb_build_object('state','too_large'); end if;
    result:=result||jsonb_build_object(part.name,items);
    if octet_length(result::text)>2097152 then return jsonb_build_object('state','too_large'); end if;
  end loop;

  -- Every object must have its exact upload identity and immutable digest/size.
  -- The archive assembler still has to retrieve and verify its actual bytes.
  if exists(select 1 from public.community_upload_sessions x where x.owner_uid=v_uid
      and x.object_path<>v_uid::text||'/'||x.id::text||'/snapshot.json')
    or exists(select 1 from public.community_submissions s left join public.community_upload_sessions x on x.id=s.upload_session_id
      where s.owner_uid=v_uid and (x.id is null or x.owner_uid is distinct from v_uid
        or s.object_path<>x.object_path or s.sha256<>x.sha256 or s.byte_length<>x.byte_length)) then
    raise exception 'export_object_identity_invalid';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('uploadId',x.id,'submissionId',s.id,
      'path',x.object_path,'sha256',x.sha256,'bytes',x.byte_length,
      'availability',case when x.purged_at is not null then 'purged' when s.id is not null then 'required' else 'unsubmitted' end)
      order by x.created_at,x.id),'[]'::jsonb)
    into objects from public.community_upload_sessions x
    left join public.community_submissions s on s.upload_session_id=x.id and s.owner_uid=v_uid where x.owner_uid=v_uid;
  if octet_length(result::text)+octet_length(objects::text)>2097152 then return jsonb_build_object('state','too_large'); end if;
  return jsonb_build_object('state','ready','schema','storyforge.community-personal-records.v1',
    'requestId',p_request,'userId',v_uid,'readAt',now(),'records',result,'objects',objects,
    'archiveComplete',false);
end $$;
revoke all on function sf_community_internal.export_personal_records(uuid,text,text) from public,anon,authenticated,service_role;
grant usage on schema sf_community_internal to storyforge_accounts_runtime;
grant execute on function sf_community_internal.export_personal_records(uuid,text,text) to storyforge_accounts_runtime;
commit;
