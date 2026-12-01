// Copy this release bootstrap into the content repository. Runtime source stays
// in the private platform repository and is pinned by account-build.json.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, mkdir, cp, access, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const config = JSON.parse(await readFile(join(root, 'account-build.json'), 'utf8'));
if (Object.keys(config).sort().join(',') !== 'platformCommit,surface' ||
  !/^[a-f0-9]{40}$/.test(config.platformCommit) || !['community', 'academy'].includes(config.surface))
  throw Error('Invalid pinned account build configuration');
const work = await mkdtemp(join(tmpdir(), 'sf-content-account-'));
const output = join(root, '.vercel/output');
try { await access(output); throw Error('Existing deployment output must be inspected first'); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
const env = { ...process.env, VITE_COMMUNITY_ACCOUNTS_REQUIRED: '1' };
delete env.SF_ACCOUNT_PLATFORM_DEPLOY_KEY;
function run(command, args, cwd, extra = {}) {
  const r = spawnSync(command, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit' });
  if (r.status !== 0) throw Error('Protected content build failed');
}
let platform;
if (process.argv.length === 4 && process.argv[2] === '--local-platform' && process.env.VERCEL !== '1') {
  platform = resolve(process.argv[3]);
} else {
  if (process.argv.length !== 2) throw Error('Unexpected build arguments');
  const key = process.env.SF_ACCOUNT_PLATFORM_DEPLOY_KEY;
  if (!key || !key.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----') || key.length > 16384)
    throw Error('Read-only platform deployment key required; static fallback prohibited');
  const keyPath = join(work, 'source-key'), hosts = join(work, 'known_hosts');
  await writeFile(keyPath, key.endsWith('\n') ? key : key + '\n', { mode: 0o600 });
  await writeFile(hosts, '[ssh.github.com]:443 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n', { mode: 0o600 });
  platform = join(work, 'platform');
  await mkdir(platform);
  const git = { GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND:
    `ssh -i ${keyPath} -o ForwardAgent=no -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${hosts}` };
  run('git', ['init', '--quiet'], platform, git);
  run('git', ['remote', 'add', 'origin', 'ssh://git@ssh.github.com:443/yuanbw2025/storyforge-platform.git'], platform, git);
  run('git', ['fetch', '--quiet', '--depth=1', 'origin', config.platformCommit], platform, git);
  run('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD'], platform, git);
  await unlink(keyPath);
  // Build-only checkout does not need API native database install scripts.
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], platform);
}
const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: platform, encoding: 'utf8' });
if (sha.status !== 0 || sha.stdout.trim() !== config.platformCommit) throw Error('Account runtime revision mismatch');
run('npm', ['run', 'build', '-w', '@storyforge-platform/contracts'], platform);
if (config.surface === 'community') run(process.execPath, ['build.mjs'], root);
else run('npm', ['run', 'build'], root);
const artifact = join(work, 'artifact');
const script = config.surface === 'community' ? 'build-community-portal-account.mjs' : 'build-protected-static.mjs';
run(process.execPath, [join(platform, 'scripts', script), config.surface === 'community' ? root : join(root, 'dist'), artifact], platform);
await mkdir(join(root, '.vercel'), { recursive: true });
await cp(join(artifact, '.vercel/output'), output, { recursive: true });
console.log('Protected content deployment prepared; no public-content fallback is available.');
