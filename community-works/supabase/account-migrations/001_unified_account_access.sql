-- Coordinated cutover only, after platform account migration 015 and the gated
-- community BFF are deployed. Keep separate from the legacy public-site batch.
-- No fallback to anonymous reads on rollback. Preserve all works and Auth UUIDs.
begin;
do $$ begin
  if not exists(select 1 from information_schema.columns where table_schema='sf_accounts'
    and table_name='profiles' and column_name='credential_not_before') then
    raise exception 'unified_accounts_015_required';
  end if;
end $$;
create schema sf_community_internal;
revoke all on schema sf_community_internal from public,anon,authenticated,service_role;

create function sf_community_internal.require_active_actor(p_uid uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform p.uid from sf_accounts.profiles p join auth.users u on u.id=p.uid
    join sf_accounts.feature_grants g on g.uid=p.uid and g.feature='community.read'
  where p.uid=p_uid and p.status='active' and u.deleted_at is null
    and u.email_confirmed_at is not null and coalesce(u.email,'')<>'' and not coalesce(u.is_anonymous,false)
    and (u.banned_until is null or u.banned_until<=now()) and g.revoked_at is null
    and (g.expires_at is null or g.expires_at>now()) for update of p;
  if not found then raise exception 'account_access_denied' using errcode='42501'; end if;
end $$;
revoke all on function sf_community_internal.require_active_actor(uuid) from public,anon,authenticated,service_role;

-- An already verified legacy JWT also needs its real provider session and the
-- current account/grant. Refreshing an old session cannot bypass a global exit.
create function public.community_account_access(p_actor_uid uuid,p_session_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from sf_accounts.profiles p join auth.users u on u.id=p.uid
    join auth.sessions s on s.user_id=p.uid and s.id=p_session_id
    join sf_accounts.feature_grants g on g.uid=p.uid and g.feature='community.read'
    where p.uid=p_actor_uid and p.status='active' and u.deleted_at is null
      and u.email_confirmed_at is not null and coalesce(u.email,'')<>'' and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=now()) and g.revoked_at is null
      and (g.expires_at is null or g.expires_at>now()) and s.created_at>=p.credential_not_before
      and (s.not_after is null or s.not_after>now()))
$$;
revoke all on function public.community_account_access(uuid,uuid) from public,anon,authenticated;
grant execute on function public.community_account_access(uuid,uuid) to service_role;

-- Preserve the reviewed business implementations, but make every owner entry
-- acquire the same profile lock as closure/ban before touching content rows.
-- Original routines move into an inaccessible schema, so no legacy RPC alias
-- can skip the wrapper. Require the exact reviewed signatures/actor argument.
do $migration$
declare entry record; f record; args text; invocation text; body text; result text;
begin
  for entry in select * from (values
    ('community_allocate_upload_session','p_owner_uid'),
    ('community_choose_work','p_actor_uid'),
    ('community_social_action','p_actor_uid'),
    ('community_social_private','p_actor_uid'),
    ('community_social_state','p_actor_uid'),
    ('community_conversation','p_actor_uid'),
    ('community_file_comment','p_author_uid'),
    ('community_file_comment_v2','p_author_uid'),
    ('community_withdraw_comment','p_actor_uid'),
    ('community_file_report','p_reporter_uid'),
    ('community_file_comment_report','p_reporter_uid'),
    ('community_owner_withdraw','p_owner_uid'),
    ('community_file_appeal','p_owner_uid')
  ) as required(name,actor) loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=entry.name)<>1 then
      raise exception 'unexpected_account_rpc_signature';
    end if;
    select p.oid,p.proname,p.proargnames,p.proretset,pg_get_function_arguments(p.oid) as declarations,
      pg_get_function_identity_arguments(p.oid) as signature,pg_get_function_result(p.oid) as returns
      into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=entry.name;
    if not entry.actor=any(f.proargnames) or f.proretset then raise exception 'unsupported_account_rpc_signature'; end if;
    select string_agg(quote_ident(a),',') into args from unnest(f.proargnames) a;
    invocation:=format('sf_community_internal.%I(%s)',f.proname,args);
    body:=format('begin perform sf_community_internal.require_active_actor(%I); return %s; end',entry.actor,invocation);
    execute format('alter function public.%I(%s) set schema sf_community_internal',f.proname,f.signature);
    execute format('revoke all on function sf_community_internal.%I(%s) from public,anon,authenticated,service_role',f.proname,f.signature);
    execute format('create function public.%I(%s) returns %s language plpgsql security definer set search_path='''' as %L',f.proname,f.declarations,f.returns,body);
    execute format('revoke all on function public.%I(%s) from public,anon,authenticated',f.proname,f.signature);
    execute format('grant execute on function public.%I(%s) to service_role',f.proname,f.signature);
  end loop;
end $migration$;

-- These writes can also come from an in-flight verifier or model worker. Their
-- transaction must serialize with closure and cannot publish after withdrawal.
create function sf_community_internal.guard_content_owner() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_uid uuid;
begin
  if TG_TABLE_NAME='community_publications' then
    if new.status<>'published' then return new; end if;
    select owner_uid into v_uid from public.community_submissions where id=new.submission_id;
  elsif TG_TABLE_NAME='community_comments' then
    if TG_OP='UPDATE' and new.status<>'approved' then return new; end if;
    v_uid:=new.author_uid;
  else v_uid:=new.owner_uid;
  end if;
  perform sf_community_internal.require_active_actor(v_uid);
  return new;
end $$;
revoke all on function sf_community_internal.guard_content_owner() from public,anon,authenticated,service_role;
create trigger community_account_submission before insert on public.community_submissions for each row execute function sf_community_internal.guard_content_owner();
create trigger community_account_upload before insert on public.community_upload_sessions for each row execute function sf_community_internal.guard_content_owner();
create trigger community_account_publication before insert or update of status on public.community_publications for each row execute function sf_community_internal.guard_content_owner();
create trigger community_account_comment before insert or update of status on public.community_comments for each row execute function sf_community_internal.guard_content_owner();

-- All table/legacy RPC reads now go through the authenticated BFF. Retain its
-- existing narrow service grants and moderation-state checks, not a public key.
do $$ declare t record; f record;begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','v','m','p') and c.relname like 'community\_%' escape '\' loop
    execute format('revoke all on table public.%I from public,anon,authenticated',t.relname);
  end loop;
  for f in select p.proname,pg_get_function_identity_arguments(p.oid) as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'community\_%' escape '\' loop
    execute format('revoke all on function public.%I(%s) from public,anon,authenticated',f.proname,f.signature);
  end loop;
end $$;
grant execute on function public.community_read_part(text,integer,integer,integer),
  public.community_read_toc_page(text,integer,integer,integer),public.community_read_comments(text,integer,integer) to service_role;
notify pgrst,'reload schema';
commit;
