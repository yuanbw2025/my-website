-- Apply after account cutover 001. No historical backfill or invented site.
begin;
create function sf_community_internal.record_submission_usage() returns trigger
language plpgsql security definer set search_path='' as $$
declare event_time timestamptz := now();
begin
  -- The accepted submission and its usage event commit or roll back together.
  -- Browser retries returning an existing receipt do not insert another row.
  insert into sf_accounts.usage_events(id,uid,kind,module,site,occurred_at)
    values(new.id,new.owner_uid,'submission_created','community','unknown',event_time);
  insert into sf_accounts.usage_daily(uid,day,module,submitted)
    values(new.owner_uid,(event_time at time zone 'Asia/Shanghai')::date,'community',true)
    on conflict(uid,day,module) do update set submitted=true;
  insert into sf_accounts.usage_cohorts(uid,first_day)
    values(new.owner_uid,(event_time at time zone 'Asia/Shanghai')::date)
    on conflict(uid) do update set first_day=least(sf_accounts.usage_cohorts.first_day,excluded.first_day);
  return new;
end $$;
revoke all on function sf_community_internal.record_submission_usage() from public,anon,authenticated,service_role;
create trigger community_account_submission_usage after insert on public.community_submissions
  for each row execute function sf_community_internal.record_submission_usage();
commit;
