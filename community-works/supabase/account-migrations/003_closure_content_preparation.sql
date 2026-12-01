-- Worker-only closeout preparation. This does not report account deletion or
-- storage erasure. Retention/object purge must finish independently before the
-- public closure flow can be enabled. Never accept an arbitrary actor UUID.
begin;
create table sf_community_internal.closure_content (
  request_id uuid primary key references sf_accounts.closures(id),
  uid uuid not null unique references auth.users(id),
  submission_count integer not null check(submission_count>=0),
  comment_count integer not null check(comment_count>=0),
  retained_until timestamptz not null,
  prepared_at timestamptz not null default now(),
  check(retained_until>prepared_at and retained_until<=prepared_at+interval '180 days')
);
create table sf_community_internal.closure_objects (
  request_id uuid not null references sf_community_internal.closure_content(request_id),
  upload_id uuid not null references public.community_upload_sessions(id),
  object_path text not null,
  reason text not null check(reason in ('moderation_retention','upload_grace')),
  purge_after timestamptz not null,
  purged_at timestamptz,
  primary key(request_id,upload_id), unique(object_path)
);
alter table sf_community_internal.closure_content enable row level security;
alter table sf_community_internal.closure_objects enable row level security;
revoke all on sf_community_internal.closure_content,sf_community_internal.closure_objects from public,anon,authenticated,service_role;
grant usage on schema sf_community_internal to storyforge_accounts_closure_worker;
grant select on sf_community_internal.closure_content,sf_community_internal.closure_objects to storyforge_accounts_closure_worker;
create policy closure_worker_read on sf_community_internal.closure_content for select to storyforge_accounts_closure_worker using(true);
create policy closure_worker_read on sf_community_internal.closure_objects for select to storyforge_accounts_closure_worker using(true);

create function sf_community_internal.prepare_closure_content(p_request uuid,p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_uid uuid; v_until timestamptz; v_created timestamptz; v_submissions integer; v_comments integer; r record;
begin
  select c.uid,c.created_at,c.created_at+interval '180 days' into v_uid,v_created,v_until
  from sf_accounts.closures c join sf_accounts.profiles p on p.uid=c.uid
  where c.id=p_request and c.phase='community' and c.state='running' and c.lease_id=p_lease
    and c.lease_until>now() and p.status='closing' for update of c,p;
  if not found then raise exception 'closure_not_ready'; end if;
  if v_until<=now() then raise exception 'closure_retention_review'; end if;
  if exists(select 1 from public.community_reviewers where uid=v_uid and active) then
    raise exception 'closure_reviewer_requires_review';
  end if;
  -- A malformed old object path must stop the transaction rather than broaden
  -- the worker's Storage deletion scope to another owner's prefix.
  if exists(select 1 from public.community_upload_sessions u where u.owner_uid=v_uid
    and u.object_path<>v_uid::text||'/'||u.id::text||'/snapshot.json') then
    raise exception 'closure_object_path_invalid';
  end if;
  if exists(select 1 from public.community_submissions s join public.community_upload_sessions u on u.id=s.upload_session_id
    where s.owner_uid=v_uid and (u.owner_uid<>v_uid or s.object_path<>u.object_path)) then
    raise exception 'closure_object_owner_invalid';
  end if;
  if exists(select 1 from public.community_upload_sessions u where u.owner_uid=v_uid
    and u.expires_at>v_created+interval '48 hours') then
    raise exception 'closure_upload_retention_review';
  end if;
  if exists(select 1 from public.community_publications p join public.community_works w on w.id=p.community_work_id
    left join public.community_submissions s on s.id=p.submission_id
    where w.owner_uid=v_uid and (s.id is null or s.owner_uid<>v_uid)) then
    raise exception 'closure_legacy_owner_review';
  end if;
  -- Call the preserved reviewed state machines, not the active-owner wrapper:
  -- the requester is already closing and cannot use normal author endpoints.
  for r in select id,sha256 from public.community_submissions where owner_uid=v_uid order by id for update loop
    perform sf_community_internal.community_owner_withdraw(v_uid,r.id,r.sha256);
  end loop;
  for r in select id from public.community_comments where author_uid=v_uid order by id for update loop
    perform sf_community_internal.community_withdraw_comment(v_uid,r.id);
  end loop;
  if exists(select 1 from public.community_publications p join public.community_submissions s on s.id=p.submission_id
      where s.owner_uid=v_uid and p.status='published')
    or exists(select 1 from public.community_submissions where owner_uid=v_uid and status<>'withdrawn')
    or exists(select 1 from public.community_comments where author_uid=v_uid and status in ('pending','approved')) then
    raise exception 'closure_content_still_visible';
  end if;
  select count(*)::integer into v_submissions from public.community_submissions where owner_uid=v_uid;
  select count(*)::integer into v_comments from public.community_comments where author_uid=v_uid;
  insert into sf_community_internal.closure_content(request_id,uid,submission_count,comment_count,retained_until)
    values(p_request,v_uid,v_submissions,v_comments,v_until) on conflict(request_id) do nothing;
  -- Keep exact object identities for deletion/readback. A previously issued
  -- signed upload cannot be considered gone merely because no object exists yet.
  insert into sf_community_internal.closure_objects(request_id,upload_id,object_path,reason,purge_after)
    select p_request,u.id,u.object_path,
      case when s.id is null then 'upload_grace' else 'moderation_retention' end,
      case when s.id is null then greatest(u.expires_at,v_created+interval '48 hours') else v_until end
    from public.community_upload_sessions u left join public.community_submissions s on s.upload_session_id=u.id
    where u.owner_uid=v_uid and u.purged_at is null on conflict(request_id,upload_id) do nothing;
  if exists(select 1 from sf_community_internal.closure_content where request_id=p_request
    and (uid<>v_uid or submission_count<>v_submissions or comment_count<>v_comments or retained_until<>v_until)) then
    raise exception 'closure_content_changed';
  end if;
  return jsonb_build_object('state','prepared','submissions',v_submissions,'comments',v_comments,
    'objects',(select count(*) from sf_community_internal.closure_objects where request_id=p_request),
    'retainedUntil',v_until);
end $$;
revoke all on function sf_community_internal.prepare_closure_content(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function sf_community_internal.prepare_closure_content(uuid,uuid) to storyforge_accounts_closure_worker;
commit;
