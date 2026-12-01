/** Preview-only migration rehearsal. No identities or content are modified. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { request } from '@playwright/test'

assert.equal(process.argv[2], '--execute-preview-migration')
const root = join(homedir(), '.local/share/storyforge-account-ops')
const project = 'gegkmxnrbebcebwqtpnw'
const config = JSON.parse(await readFile(join(root, 'cloud-center-config.json'), 'utf8'))
assert.equal(config.issuer, `https://${project}.supabase.co/auth/v1`)
const pat = (await readFile(join(root, 'supabase-access-token'), 'utf8')).trim()
const http = await request.newContext({ proxy: { server: 'http://127.0.0.1:7897' } })
const migration = await readFile(new URL('../supabase/account-migrations/007_closed_author_visibility.sql', import.meta.url), 'utf8')
const exists = "select to_regclass('public.community_account_publications') is not null as present"
const tables = ['auth.users', 'sf_accounts.profiles', 'sf_accounts.recovery_clock',
  'public.community_publications', 'public.community_comments', 'public.community_submissions', 'public.community_works']
const baseline = tables.map(table => `select '${table}' relation,count(*)::int count,
 md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),'')) digest from ${table} t`).join(' union all ')
const rights = `select
 has_table_privilege('service_role','public.community_account_publications','select') service,
 has_table_privilege('anon','public.community_account_publications','select') anon,
 has_table_privilege('authenticated','public.community_account_comments','select') authenticated,
 has_function_privilege('service_role','sf_community_internal.community_social_state(text,uuid)','execute') bypass`;
const expectedRights = [{ service: true, anon: false, authenticated: false, bypass: false }]
async function query(sql) {
  const response = await http.post(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    headers: { authorization: `Bearer ${pat}` }, data: { query: sql }, timeout: 50000, maxRedirects: 0,
  })
  if (response.status() !== 201) {
    await writeFile(join(root, `closed-author-error-${Date.now()}.json`), await response.text(), { mode: 0o600, flag: 'wx' })
    throw new Error('Preview SQL failed; private evidence saved')
  }
  return response.json()
}
try {
  assert.equal((await query(exists))[0].present, false, 'Migration present; inspect existing receipt')
  const before = await query(baseline)
  const ddl = migration.replace(/^begin;$/m, '').replace(/^commit;$/m, '')
  assert.deepEqual(await query(`begin;${ddl}\n${rights};rollback;`), expectedRights)
  assert.equal((await query(exists))[0].present, false)
  assert.deepEqual(await query(baseline), before)
  await query(migration)
  assert.deepEqual(await query(baseline), before)
  assert.deepEqual(await query(rights), expectedRights)
  const evidence = {
    at: new Date().toISOString(), migration: 'community-007_closed_author_visibility', project: 'preview',
    sha256: createHash('sha256').update(migration).digest('hex'),
    ddlRehearsalRolledBack: true, sourceRowsAndIdentityDigestsUnchanged: true,
    restrictedPrivilegesVerified: true, ddlInstalled: true, productionChanged: false,
    completeContentRestoreVerified: false,
  }
  await writeFile(join(root, 'preview-community-migration-007.json'), JSON.stringify(evidence, null, 2), { mode: 0o600, flag: 'wx' })
  console.info(JSON.stringify(evidence))
} finally { await http.dispose() }
