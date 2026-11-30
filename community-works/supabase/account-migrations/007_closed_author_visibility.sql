-- Read projections prevent an old restored publication/comment status from
-- overriding a currently closed identity. No source record is changed.
begin;
do $views$
declare columns text;
begin
 select string_agg(case when attname='status' then
  'case when exists(select 1 from public.community_submissions s join public.community_works w on w.id=p.community_work_id and w.owner_uid=s.owner_uid join sf_accounts.profiles a on a.uid=s.owner_uid join auth.users u on u.id=a.uid where s.id=p.submission_id and a.status in (''active'',''banned'') and u.deleted_at is null) then p.status else ''taken_down''::text end as status'
  else format('p.%I',attname) end,',' order by attnum) into columns
 from pg_attribute where attrelid='public.community_publications'::regclass and attnum>0 and not attisdropped;
 execute 'create view public.community_account_publications with (security_barrier=true) as select '||columns||' from public.community_publications p';
 select string_agg(case when attname='status' then
  'case when exists(select 1 from sf_accounts.profiles a join auth.users u on u.id=a.uid where a.uid=c.author_uid and a.status in (''active'',''banned'') and u.deleted_at is null) then c.status else ''taken_down''::text end as status'
  else format('c.%I',attname) end,',' order by attnum) into columns
 from pg_attribute where attrelid='public.community_comments'::regclass and attnum>0 and not attisdropped;
 execute 'create view public.community_account_comments with (security_barrier=true) as select '||columns||' from public.community_comments c';
end $views$;
revoke all on public.community_account_publications,public.community_account_comments from public,anon,authenticated;
grant select on public.community_account_publications,public.community_account_comments to service_role;

-- Reuse exact existing readers and actor-checked business routines. Only FROM
-- and JOIN relation references change, never writes, row types or privileges.
-- Matching by schema/signature and refusing missing dependencies prevents a
-- partially installed migration from silently leaving an older public reader.
do $readers$
declare entry record; f record; original text; revised text;
begin
 for entry in select * from (values
  ('public','community_read_part'),('public','community_read_toc_page'),('public','community_read_comments'),
  ('sf_community_internal','community_social_state'),('sf_community_internal','community_social_private'),
  ('sf_community_internal','community_conversation'),('sf_community_internal','community_social_action'),
  ('sf_community_internal','community_file_comment'),('sf_community_internal','community_file_comment_v2')
 ) targets(schema_name,function_name) loop
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=entry.schema_name and p.proname=entry.function_name)<>1 then
    raise exception 'unexpected_visibility_dependency';
  end if;
  select p.oid,p.proretset into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname=entry.schema_name and p.proname=entry.function_name;
  if f.proretset then raise exception 'unexpected_visibility_signature';end if;
  original:=pg_get_functiondef(f.oid);
  revised:=regexp_replace(original,'\m(from|join)([[:space:]]+)(public\.)?community_publications\M','\1\2public.community_account_publications','gi');
  revised:=regexp_replace(revised,'\m(from|join)([[:space:]]+)(public\.)?community_comments\M','\1\2public.community_account_comments','gi');
  if revised=original then raise exception 'visibility_reader_not_rewritten';end if;
  execute revised;
 end loop;
end $readers$;
commit;
