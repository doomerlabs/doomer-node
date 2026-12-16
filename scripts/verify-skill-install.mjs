// Exercise the published download and real skills CLI without touching user tools.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { pack } from './release.mjs';
import { execFile } from 'node:child_process';
const exec = promisify(execFile);
const home = await mkdtemp(join(tmpdir(), 'doomer-real-install-'));

function installerEnv(home) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DOOMER_|CODEX_|CLAUDE_|npm_)/i.test(name)));
  return {
    ...clean,
    HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'),
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    DOOMER_HOME: join(home, 'manager'), DOOMER_BIN_DIR: join(home, 'bin'),
  };
}

async function verifyBetaUpgrade(candidate, metadata) {
  const beta = '0.1.0-beta.36';
  const prefix = join(home, 'beta');
  const profile = join(home, 'upgrade');
  const api = 'http://127.0.0.1:1/api';
  const options = {
    cwd: home, timeout: 180000, maxBuffer: 4 * 1024 * 1024,
    env: installerEnv(profile),
  };
  await exec('npm', ['install', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', `@doomerlabs/doomer@${beta}`], options);
  const previous = join(prefix, 'node_modules', '@doomerlabs', 'doomer', 'bin', 'doomer.js');
  const receipt = async () => JSON.parse(await readFile(join(profile, 'manager', 'state.json'), 'utf8'));
  const hooks = async () => JSON.parse(await readFile(join(profile, '.codex', 'hooks.json'), 'utf8'));
  await exec(process.execPath, [previous, 'install', '--agent', 'codex', '--api-url', api, '--approve-uploads', '--json'], options);
  const before = await receipt();
  const registered = await hooks();
  assert.equal(before.cliVersion, beta);
  assert.equal(before.native.source, 'package-pinned');
  assert.deepEqual(before.grants.map(grant => grant.api), [api]);
  assert.ok(registered.hooks.UserPromptSubmit.some(group => group.hooks.some(hook => hook.command.includes(before.executable))));

  await exec(process.execPath, [candidate, 'update', '--json'], options);
  const after = await receipt();
  assert.equal(after.cliVersion, metadata.version);
  assert.equal(after.native.source, 'stable');
  assert.equal(after.native.version, metadata.doomer.cliVersion);
  assert.notEqual(after.native.sha256, before.native.sha256);
  assert.equal(after.executable, before.executable);
  assert.equal(await realpath(after.executable), await realpath(after.native.path));
  assert.equal((await exec(after.executable, ['--version'], options)).stdout.split(/\s+/)[1], after.native.version);
  assert.deepEqual(after.grants, before.grants);
  assert.deepEqual(await hooks(), registered, 'preserve the existing Codex hook commands');
  console.log(`Verified upgrade from npm ${beta} to ${metadata.version} with the stable CLI and existing Codex hooks.`);
}

const env = installerEnv(home);
try {
  const artifactDirectory = process.argv[2] ? resolve(process.argv[2]) : join(home, 'artifact');
  const evidence = process.argv[2]
    ? JSON.parse(await readFile(join(artifactDirectory, 'evidence.json'), 'utf8'))
    : (await pack(artifactDirectory)).evidence;
  const metadata = JSON.parse(await readFile(resolve('package.json'), 'utf8'));
  assert.equal(evidence.name, metadata.name, 'artifact package must match this checkout');
  assert.equal(evidence.version, metadata.version, 'artifact version must match this checkout');
  const { stdout: commit } = await exec('git', ['rev-parse', 'HEAD']);
  assert.equal(evidence.commit, commit.trim(), 'artifact commit must match this checkout');
  const tarball = join(artifactDirectory, `doomerlabs-doomer-${evidence.version}.tgz`);
  const actualIntegrity = 'sha512-' + createHash('sha512').update(await readFile(tarball)).digest('base64');
  assert.equal(actualIntegrity, evidence.integrity, 'rehearse exactly the recorded npm artifact');
  const prefix = join(home, 'candidate');
  await exec('npm', ['install', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], {
    env, timeout: 120000, maxBuffer: 4 * 1024 * 1024,
  });
  const executable = join(prefix, 'node_modules', '@doomerlabs', 'doomer', 'bin', 'doomer.js');
  if (!metadata.version.includes('-beta.')) await verifyBetaUpgrade(executable, metadata);
  const runManager = args => exec(process.execPath, [executable, ...args], {
    cwd: process.cwd(), env, timeout: 180000, maxBuffer: 4 * 1024 * 1024,
  });
  const { stdout } = await runManager(['install', '--no-hooks', '--json']);
  const result = JSON.parse(stdout);
  assert.equal(result.ready, true);
  assert.equal(result.capabilities.watchAgentHook, true);
  assert.equal(result.uploadApproved, false, 'rehearsal does not grant upload permission');
  assert.deepEqual(result.hooks, []);
  await assert.rejects(readFile(join(home, '.codex/hooks.json')), { code: 'ENOENT' });
  await assert.rejects(runManager(['onboard', '--agent', 'codex', '--json']), /Upload approval is required/);
  await runManager(['install-hooks', '--agent', 'codex']);
  const state = JSON.parse(await readFile(join(home, 'manager', 'state.json'), 'utf8'));
  assert.equal(state.native.version, metadata.doomer.cliVersion);
  assert.deepEqual(state.grants, [], 'installing hooks does not grant upload permission');
  assert.match(await readFile(join(home, '.agents/skills/doomer/SKILL.md'), 'utf8'), /^name:\s*doomer\s*$/m);
  const hooks = JSON.parse(await readFile(join(home, '.codex/hooks.json'), 'utf8'));
  assert.ok(hooks.hooks.UserPromptSubmit.some(group => group.hooks.some(hook => hook.command.includes(' watch agent '))));

  const agySetup = ['onboard', '--agent', 'antigravity', '--antigravity-review-permission', 'allow', '--api-url', 'http://127.0.0.1:1/api', '--json'];
  await assert.rejects(runManager(agySetup), /Upload approval is required/);
  const antigravity = JSON.parse((await runManager([...agySetup, '--approve-uploads'])).stdout);
  assert.equal(antigravity.ready, true);
  assert.equal(antigravity.uploadApproved, true);
  assert.equal(antigravity.api, 'http://127.0.0.1:1/api', 'the rehearsal grant is limited to loopback');
  assert.equal(antigravity.antigravityReviewPermission, 'allow');
  assert.match(await readFile(join(home, '.gemini/config/skills/doomer/SKILL.md'), 'utf8'), /^name:\s*doomer\s*$/m);
  const diagnosed = JSON.parse((await runManager(['doctor', '--json'])).stdout);
  const agyHooks = diagnosed.hooks.find(hook => hook.agent === 'antigravity');
  assert.equal(agyHooks?.configured, true);
  assert.equal(agyHooks.enabled, true);
  assert.equal(agyHooks.activation, 'unverified', 'an installed hook still needs an Antigravity session');
  console.log('Packed-artifact isolated install passed: pinned Go CLI and skill, Codex and Antigravity hooks, and separate upload approval.');
} finally {
  await rm(home, { recursive: true, force: true });
}
