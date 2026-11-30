import { readFileSync } from 'node:fs'
import { database } from './database-fixture.mjs'
const migration = readFileSync(new URL('../supabase/account-migrations/001_unified_account_access.sql', import.meta.url), 'utf8')
export async function unifiedDatabase() {
  const db = await database()
  // The account schema is owned by the platform repository. This is its narrow
  // integration contract; provider sessions are fixtures, not live Auth proof.
  await db.exec(`alter table auth.users add column email text default 'synthetic@example.test',
    add column email_confirmed_at timestamptz default now(), add column is_anonymous boolean default false,
    add column banned_until timestamptz, add column deleted_at timestamptz;
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default now(),not_after timestamptz);
    create schema sf_accounts;
    create table sf_accounts.profiles(uid uuid primary key,status text default 'active',credential_not_before timestamptz default '-infinity');
    create table sf_accounts.feature_grants(uid uuid,feature text,revoked_at timestamptz,expires_at timestamptz);
    insert into sf_accounts.profiles(uid) select id from auth.users;
    insert into sf_accounts.feature_grants(uid,feature) select id,'community.read' from auth.users;
    alter role service_role bypassrls;`)
  await db.exec(migration)
  return db
}
