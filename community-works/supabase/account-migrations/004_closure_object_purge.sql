-- Private object erasure after the recorded deadline. No caller can supply a
-- bucket, prefix or owner. Storage API deletion must be followed by a separate
-- database absence check before the receipt is committed.
begin;
alter table sf_community_internal.closure_objects
  add column lease_id uuid,
  add column lease_until timestamptz,
  add column attempts integer not null default 0 check(attempts between 0 and 10),
  add column next_attempt_at timestamptz not null default now(),
  add constraint closure_object_lease_pair check((lease_id is null)=(lease_until is null));
create index closure_object_purge_due on sf_community_internal.closure_objects(purge_after,next_attempt_at)
  where purged_at is null and attempts<10;

create function sf_community_internal.claim_closure_object()
returns table(request_id uuid,upload_id uuid,uid uuid,object_path text,lease_id uuid)
language plpgsql security definer set search_path='' as $$
declare r record; v_lease uuid:=gen_random_uuid();
begin
  select o.request_id,o.upload_id,c.uid into r
  from sf_community_internal.closure_objects o
  join sf_community_internal.closure_content c on c.request_id=o.request_id
  join sf_accounts.profiles p on p.uid=c.uid
  where o.purged_at is null and o.purge_after<=now() and o.next_attempt_at<=now()
    and o.attempts<10 and (o.lease_until is null or o.lease_until<=now()) and p.status in ('closing','closed')
  order by o.purge_after,o.upload_id for update of o skip locked limit 1;
  if not found then return; end if;
  return query update sf_community_internal.closure_objects o
    set lease_id=v_lease,lease_until=now()+interval '1 minute',attempts=o.attempts+1
    where o.request_id=r.request_id and o.upload_id=r.upload_id
    returning o.request_id,o.upload_id,r.uid,o.object_path,o.lease_id;
end $$;

create function sf_community_internal.closure_object_lease(p_request uuid,p_upload uuid,p_lease uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare r record;
begin
  select o.object_path,c.uid,u.owner_uid,u.expires_at,u.object_path as upload_path into r
  from sf_community_internal.closure_objects o
  join sf_community_internal.closure_content c on c.request_id=o.request_id
  join sf_accounts.profiles p on p.uid=c.uid
  join public.community_upload_sessions u on u.id=o.upload_id
  where o.request_id=p_request and o.upload_id=p_upload and o.lease_id=p_lease
    and o.lease_until>now() and o.purge_after<=now() and o.purged_at is null
    and p.status in ('closing','closed') for update of o,p,u;
  if not found then return false; end if;
  if r.uid<>r.owner_uid or r.object_path<>r.upload_path
    or r.object_path<>r.uid::text||'/'||p_upload::text||'/snapshot.json' or r.expires_at>now()
    or exists(select 1 from public.community_submissions s
      where s.upload_session_id=p_upload and (s.owner_uid<>r.uid or s.status<>'withdrawn'))
    or exists(select 1 from public.community_publications p join public.community_submissions s on s.id=p.submission_id
      where s.upload_session_id=p_upload and p.status='published') then
    raise exception 'closure_object_not_safe';
  end if;
  return true;
end $$;

create function sf_community_internal.ack_closure_object(p_request uuid,p_upload uuid,p_lease uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_path text;
begin
  if not sf_community_internal.closure_object_lease(p_request,p_upload,p_lease) then return false; end if;
  select object_path into v_path from sf_community_internal.closure_objects where request_id=p_request and upload_id=p_upload;
  if exists(select 1 from storage.objects where bucket_id='community-intake' and name=v_path) then
    return false;
  end if;
  update public.community_upload_sessions set purged_at=coalesce(purged_at,now()) where id=p_upload;
  update sf_community_internal.closure_objects set purged_at=now(),lease_id=null,lease_until=null
    where request_id=p_request and upload_id=p_upload;
  return true;
end $$;

create function sf_community_internal.retry_closure_object(p_request uuid,p_upload uuid,p_lease uuid)
returns void language sql security definer set search_path='' as $$
  update sf_community_internal.closure_objects set lease_id=null,lease_until=null,
    next_attempt_at=now()+least(interval '1 day',interval '1 minute'*power(2,attempts))
    where request_id=p_request and upload_id=p_upload and lease_id=p_lease and lease_until>now() and purged_at is null;
$$;
revoke all on function sf_community_internal.claim_closure_object(),
  sf_community_internal.closure_object_lease(uuid,uuid,uuid),sf_community_internal.ack_closure_object(uuid,uuid,uuid),
  sf_community_internal.retry_closure_object(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function sf_community_internal.claim_closure_object(),
  sf_community_internal.closure_object_lease(uuid,uuid,uuid),sf_community_internal.ack_closure_object(uuid,uuid,uuid),
  sf_community_internal.retry_closure_object(uuid,uuid,uuid) to storyforge_accounts_closure_worker;
commit;
