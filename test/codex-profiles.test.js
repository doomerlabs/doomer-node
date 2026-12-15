import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hookFiles, installHooks, checkHooks } from '../src/hooks.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'doomer-profiles-'));
  const env = { HOME:root, USERPROFILE:root, DOOMER_HOME:join(root,'state'), DOOMER_DEV_HOME:join(root,'dev'),
    DOOMER_DEV_INSTALL:'0', CODEX_HOME:join(root,'active'), APPDATA:join(root,'appdata'), XDG_CONFIG_HOME:join(root,'xdg') };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  const native = join(root, 'fake-cli');
  await writeFile(native, `#!${process.execPath}\nconsole.log('{"capabilities":{"watchCodexEditTargets":true}}');\n`, { mode:0o755 });
  return { root, env, native };
}

const hook = home => join(home, 'hooks.json');
const config = command => JSON.stringify({ hooks: { Stop: [{ hooks: [{ command }] }] } });

test('installation and repair cover initialized Codex homes once, including custom and Workshop homes', async t => {
  const { root, env, native } = await fixture(t);
  const account = join(root,'Library','Application Support','Codex Accounts','profiles','one','home');
  const original = join(root,'Library','Application Support','Codex Accounts','original-runtime');
  const workshop = join(root,'.config','Doomer Developer','desktop','window one','home');
  const xdg = join(env.XDG_CONFIG_HOME,'Codex Accounts','profiles','two','home');
  const app = join(env.APPDATA,'Doomer Developer','desktop','three','home');
  const standard = join(root,'.codex');
  const custom = join(root,'previous-custom');
  const dash = join(root,'.codex-work');
  const underscore = join(root,'.codex_work');
  const ignored = join(root,'project','.agents');
  const backup = join(root,'.codex-backup');
  for (const dir of [env.DOOMER_HOME, account, original, workshop, xdg, app, standard, custom, dash, underscore, ignored, backup]) {
    await mkdir(dir, { recursive:true });
  }
  await writeFile(join(standard,'config.toml'), '# preserve');
  await writeFile(join(dash,'config.toml'), '');
  await mkdir(join(underscore,'sessions'));
  await writeFile(join(backup,'auth.json'), '{}');
  await symlink(join(root,'unused-auth'), join(account,'auth.json'));
  await writeFile(hook(original), '{}');
  await writeFile(join(workshop,'config.toml'), '# workshop');
  await writeFile(hook(xdg), config('echo keep'));
  await mkdir(join(app,'sessions'));
  await writeFile(hook(custom), config('old --owner=doomer-node --agent=codex'));
  await writeFile(hook(ignored), config('old --owner=doomer-node --agent=antigravity'));
  await writeFile(join(env.DOOMER_HOME,'state.json'), JSON.stringify({hookFiles:[hook(custom),hook(ignored)]}));
  const expected = [env.CODEX_HOME, standard, dash, underscore, account, original, workshop, xdg, app, custom].map(hook);
  assert.deepEqual(await hookFiles('codex'), expected);
  assert.equal((await checkHooks('codex',native)).configured, false);
  await assert.rejects(lstat(hook(workshop)), { code: 'ENOENT' });
  const installed = await installHooks('codex', native);
  assert.deepEqual(installed.profiles.map(p => p.file), expected);
  for (const path of expected) {
    const hooks = JSON.parse(await readFile(path)).hooks;
    for (const event of ['UserPromptSubmit','PreToolUse','Stop','Interrupt']) {
      assert.equal(hooks[event].flatMap(g => g.hooks).filter(h => h.command.includes('--agent=codex')).length, 1);
    }
  }
  assert.equal(await readFile(join(workshop,'config.toml'),'utf8'), '# workshop');
  assert.equal(JSON.parse(await readFile(hook(xdg))).hooks.Stop[0].hooks[0].command, 'echo keep');
  assert.equal((await checkHooks('codex',native)).configured, true);
  assert.equal((await installHooks('codex',native)).changed, false);
  await assert.rejects(lstat(hook(backup)), { code: 'ENOENT' });
  const alias = join(root,'alias');
  await symlink(account, alias, 'dir');
  process.env.CODEX_HOME = alias;
  const files = await hookFiles('codex');
  assert.equal(files[0], hook(alias));
  assert.equal(files.includes(hook(account)), false);
  assert.ok(files.includes(hook(env.CODEX_HOME)), 'remember a previously active custom home');
});

test('development and production do not enroll each other’s secondary profiles', async t => {
  const { root, env } = await fixture(t);
  const dev = join(root,'.codex-dev');
  const prod = join(root,'.codex-prod');
  const fresh = join(root,'.codex-fresh');
  for (const dir of [dev, prod, fresh]) await mkdir(dir);
  await writeFile(hook(dev), config('doomer --agent=codex --owner=doomer-node-dev'));
  await writeFile(hook(prod), config('doomer --agent=codex --owner=doomer-node'));
  await writeFile(hook(fresh), '{}');
  assert.deepEqual(await hookFiles('codex'), [env.CODEX_HOME, fresh, prod].map(hook));
  process.env.DOOMER_DEV_INSTALL = '1';
  assert.deepEqual(await hookFiles('codex'), [env.CODEX_HOME, dev].map(hook));
});

test('symlinked homes are skipped and unsafe or malformed hook files stop repair before any writes', async t => {
  const { root, env, native } = await fixture(t);
  const target = join(root,'outside');
  const profile = join(root,'.codex-real');
  await mkdir(target);
  await writeFile(hook(target),'{}');
  await symlink(target, join(root,'.codex-link'), 'dir');
  assert.deepEqual(await hookFiles('codex'), [hook(env.CODEX_HOME)]);
  await mkdir(profile);
  await symlink(hook(target),hook(profile));
  const report = await checkHooks('codex', native);
  assert.match(report.profiles[1].error, /regular hook file/);
  await assert.rejects(installHooks('codex', native), /regular hook file/);
  assert.equal(await readFile(hook(target),'utf8'),'{}');
  await rm(hook(profile));
  await writeFile(hook(profile),'{');
  await assert.rejects(installHooks('codex', native), /valid JSON/);
  await assert.rejects(lstat(hook(env.CODEX_HOME)), { code: 'ENOENT' });
  await assert.rejects(lstat(env.DOOMER_HOME), { code: 'ENOENT' });
});
