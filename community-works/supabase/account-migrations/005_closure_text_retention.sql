-- Erase retained content text after closeout, without cascading through other
-- authors' replies. Referential IDs/ledger tombstones are a separate lifecycle.
begin;
alter table sf_community_internal.closure_content
  add column text_purge_state text not null default 'pending' check(text_purge_state in ('pending','blocked','done')),
  add column text_purge_reason text check(text_purge_reason in ('open_dispute','unsafe_content')),
  add column text_purged_at timestamptz,
  add column text_purged_rows bigint;
create index closure_text_due on sf_community_internal.closure_content(retained_until)
  where text_purge_state='pending';

-- Transaction-scoped authorization cannot be forged with a session variable.
-- Only the fixed redaction function can write it; it is removed before return.
create table sf_community_internal.closure_text_authorizations (
 request_id uuid primary key references sf_community_internal.closure_content(request_id),
 transaction_id bigint not null
);
alter table sf_community_internal.closure_text_authorizations enable row level security;
revoke all on sf_community_internal.closure_text_authorizations from public,anon,authenticated,service_role,storyforge_accounts_closure_worker;
create or replace function public.community_publication_identity() returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare w public.community_works%rowtype; s public.community_submissions%rowtype;
begin
  if TG_OP = 'UPDATE' then
    if new.community_work_id is distinct from old.community_work_id or
      new.approved_revision_sha256 <> old.approved_revision_sha256 or new.object_path <> old.object_path or
      new.submission_id is distinct from old.submission_id or
      (new.toc <> old.toc and not (
        old.status='taken_down' and new.status='taken_down' and new.toc='{}'::jsonb
        and new.title='[removed]' and new.author_name='[removed]' and new.description=''
        and exists(select 1 from sf_community_internal.closure_text_authorizations a
          join sf_community_internal.closure_content c on c.request_id=a.request_id
          join public.community_submissions cs on cs.id=old.submission_id
          where a.transaction_id=txid_current() and cs.owner_uid=c.uid
            and c.text_purge_state='pending' and c.retained_until<=now())
      )) then
      raise exception 'immutable_publication';
    end if;
    return new;
  end if;
  select * into s from public.community_submissions where id = new.submission_id;
  select w0.* into w from public.community_works w0 join public.community_submission_works sw on sw.work_id = w0.id
    where sw.submission_id = new.submission_id for update of w0;
  if found then
    if w.owner_uid is distinct from s.owner_uid or w.kind <> new.kind then raise exception 'work_owner_mismatch'; end if;
    if not exists(select 1 from public.community_publications where id = w.current_publication_id and status = 'published') then
      raise exception 'work_not_available';
    end if;
  else
    insert into public.community_works(owner_uid,kind) values(s.owner_uid,new.kind) returning * into w;
  end if;
  new.community_work_id := w.id;
  update public.community_publications set is_current = false where community_work_id = w.id and is_current;
  new.is_current := true;
  return new;
end $$;

create function sf_community_internal.purge_next_closure_text()
returns jsonb language plpgsql security definer set search_path='' as $$
declare r record; subs uuid[]; pubs uuid[]; comments uuid[]; jobs uuid[];
  n bigint; total bigint:=0; reason text;
begin
  select c.request_id,c.uid into r from sf_community_internal.closure_content c
    join sf_accounts.profiles p on p.uid=c.uid join auth.users u on u.id=c.uid
    where c.text_purge_state='pending' and c.retained_until<=now()
      and p.status='closed' and u.deleted_at is not null
      and not exists(select 1 from sf_community_internal.closure_objects o where o.request_id=c.request_id and o.purged_at is null)
    order by c.retained_until,c.request_id for update of c,p,u skip locked limit 1;
  if not found then return null; end if;
  select coalesce(array_agg(id),'{}'::uuid[]) into subs from public.community_submissions where owner_uid=r.uid;
  select coalesce(array_agg(id),'{}'::uuid[]) into pubs from public.community_publications
    where submission_id=any(subs) or community_work_id in(select id from public.community_works where owner_uid=r.uid);
  select coalesce(array_agg(id),'{}'::uuid[]) into comments from public.community_comments where author_uid=r.uid;
  select coalesce(array_agg(id),'{}'::uuid[]) into jobs from public.community_automod_jobs where submission_id=any(subs) or comment_id=any(comments);
  -- A pending complaint or unexpectedly visible object requires a human decision,
  -- recorded in the private queue. Do not silently extend the original deadline.
  if exists(select 1 from public.community_reports where (reporter_uid=r.uid or publication_id=any(pubs)) and status in ('open','escalated'))
    or exists(select 1 from public.community_comment_reports where (reporter_uid=r.uid or comment_id=any(comments)) and status='open')
    or exists(select 1 from public.community_appeals where (owner_uid=r.uid or submission_id=any(subs)) and status='open') then
    reason:='open_dispute';
  elsif exists(select 1 from public.community_submissions where id=any(subs) and status<>'withdrawn')
    or exists(select 1 from public.community_publications where id=any(pubs) and status<>'taken_down')
    or exists(select 1 from public.community_comments where id=any(comments) and status<>'taken_down')
    or exists(select 1 from public.community_reviewers where uid=r.uid and active)
    or exists(select 1 from public.community_automod_jobs where id=any(jobs) and lease_until>now())
    or exists(select 1 from public.community_upload_sessions where owner_uid=r.uid and (purged_at is null or expires_at>now()))
    or exists(select 1 from storage.objects o join public.community_upload_sessions s on o.bucket_id='community-intake' and o.name=s.object_path where s.owner_uid=r.uid) then
    reason:='unsafe_content';
  end if;
  if reason is not null then
    update sf_community_internal.closure_content set text_purge_state='blocked',text_purge_reason=reason where request_id=r.request_id;
    return jsonb_build_object('requestId',r.request_id,'state','blocked','reason',reason);
  end if;
  insert into sf_community_internal.closure_text_authorizations values(r.request_id,txid_current());
  update public.community_publications set title='[removed]',description='',author_name='[removed]',toc='{}'::jsonb where id=any(pubs);
  get diagnostics n=row_count; total:=total+n;
  update public.community_submissions set public_pen_name='[removed]' where id=any(subs);
  get diagnostics n=row_count; total:=total+n;
  update public.community_comments set display_name='[removed]',body='[removed]',anchor=null where id=any(comments);
  get diagnostics n=row_count; total:=total+n;
  update public.community_appeals set reason='[removed]',reviewer_note='' where owner_uid=r.uid or submission_id=any(subs);
  get diagnostics n=row_count; total:=total+n;
  update public.community_reports set details='' where reporter_uid=r.uid or publication_id=any(pubs);
  get diagnostics n=row_count; total:=total+n;
  update public.community_comment_reports set details='' where reporter_uid=r.uid or comment_id=any(comments);
  get diagnostics n=row_count; total:=total+n;
  update public.community_moderation_events set private_note='',reason_code='account_closed' where submission_id=any(subs) or actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  update public.community_comment_events set private_note='',reason_code='account_closed' where comment_id=any(comments) or actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  update public.community_report_events set private_note='',reason_code='account_closed' where actor_uid=r.uid or report_id in(select id from public.community_reports where reporter_uid=r.uid or publication_id=any(pubs));
  get diagnostics n=row_count; total:=total+n;
  update public.community_comment_report_events set private_note='',reason_code='account_closed' where actor_uid=r.uid or report_id in(select id from public.community_comment_reports where reporter_uid=r.uid or comment_id=any(comments));
  get diagnostics n=row_count; total:=total+n;
  update public.community_automod_jobs set public_projection=null,unit_hashes=null,manifest_sha256=null,reason_code='account_closed',state='stale',lease=null,lease_until=null where id=any(jobs);
  get diagnostics n=row_count; total:=total+n;
  update public.community_automod_attempts set categories='[]'::jsonb,reason_code='account_closed',response_sha256=null where job_id=any(jobs);
  get diagnostics n=row_count; total:=total+n;
  -- Private reading state does not need a residual author or manuscript copy.
  delete from public.community_notifications where recipient_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from public.community_likes where actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from public.community_bookshelf where actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from public.community_reading_progress where actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from public.community_blocks where actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  update public.community_blocks set display_name='[removed]' where blocked_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from public.community_flower_wallets where actor_uid=r.uid;
  get diagnostics n=row_count; total:=total+n;
  delete from sf_community_internal.closure_text_authorizations where request_id=r.request_id;
  update sf_community_internal.closure_content set text_purge_state='done',text_purged_at=now(),text_purged_rows=total where request_id=r.request_id;
  return jsonb_build_object('requestId',r.request_id,'state','done','processedRows',total);
end $$;
revoke all on function sf_community_internal.purge_next_closure_text() from public,anon,authenticated,service_role;
grant execute on function sf_community_internal.purge_next_closure_text() to storyforge_accounts_closure_worker;
commit;
