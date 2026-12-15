import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeHooks, hookCommand, installHooks, checkHooks, removeHooks, withoutOwnedHooks } from '../src/hooks.js';
import { exec, isolateDesktopRoots } from './helpers.js';

test.beforeEach(isolateDesktopRoots);

test('hook repair is idempotent and preserves old Doomer, unrelated hooks, permissions and trust', () => {
  const original = { permissions: { deny: ['Bash(curl *)'] }, disableAllHooks: true, hooks: {
    Stop: [{ hooks: [{ type: 'command', command: '/old/doomer agent-hook' }, { type: 'command', command: 'echo unrelated' }] }],
    PreToolUse: [{matcher:'.*',hooks:[{command:'node old hook --owner=doomer-node'},{command:'echo keep tool hook'}]}],
    PostToolUse: [{hooks:[{command:'node old hook --owner=doomer-node'}]}],
    PermissionDenied: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'echo unrelated denial' }] }],
  } };
  const next = mergeHooks(original, 'claude', '/private/with space/bin/doomer.js');
  assert.deepEqual(mergeHooks(next, 'claude', '/private/with space/bin/doomer.js'), next);
  assert.deepEqual(next.permissions, original.permissions);
  assert.equal(next.disableAllHooks, true);
  assert.equal(next.hooks.Stop.length, 2);
  assert.deepEqual(next.hooks.Stop[0], original.hooks.Stop[0]);
  assert.match(hookCommand('claude', "/a/quote'/cli.js"), /'"'"'/);
  assert.equal(original.hooks.Stop.length, 1);
  const command = next.hooks.Stop[1].hooks[0].command;
  assert.match(command, /watch agent --agent=/);
  assert.match(command, /--manager-home=/);
  assert.ok(!command.includes(process.execPath));
  assert.ok(!command.includes('hook.cjs'));
  assert.deepEqual(next.hooks.PreToolUse,[{matcher:'.*',hooks:[{command:'echo keep tool hook'}]}]);
  assert.equal(next.hooks.PostToolUse,undefined);
  assert.ok(next.hooks.SessionEnd, 'Claude cleanup hook installed');
  assert.deepEqual(next.hooks.PermissionDenied, [...original.hooks.PermissionDenied, {
    matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 5 }],
  }]);
  assert.deepEqual(withoutOwnedHooks(next).hooks.PermissionDenied, original.hooks.PermissionDenied);
  const codex = mergeHooks({}, 'codex', '/go/doomer');
  assert.ok(codex.hooks.Interrupt, 'Codex interrupted-turn cleanup installed');
  assert.equal(codex.hooks.SessionEnd, undefined);
  assert.equal(codex.hooks.PermissionDenied, undefined);
});

test('rejects malformed settings before changing them', () => {
  for (const config of [[], { hooks: [] }, { hooks: { Stop: {} } }, { hooks: { Stop: [{ hooks: [null] }] } }]) assert.throws(() => mergeHooks(config, 'codex'), /Invalid/);
});

test('Copilot hook replacement and removal preserve unrelated flat handlers', () => {
  const otherHook = { type: 'command', command: 'other', timeoutSec: 5 };
  const original = { version: 1, hooks: { agentStop: [otherHook] } };
  const installed = mergeHooks(original, 'copilot', '/first/doomer');
  installed.hooks.agentStop.push(otherHook);
  const updated = mergeHooks(installed, 'copilot', '/next/doomer');
  assert.deepEqual(updated.hooks.agentStop, [otherHook, {
    type: 'command', command: `${hookCommand('copilot', '/next/doomer')} --event=agentStop`, timeoutSec: 60,
  }, otherHook]);
  assert.deepEqual(mergeHooks(updated, 'copilot', '/next/doomer'), updated);
  assert.deepEqual(withoutOwnedHooks(updated, true), { version: 1, hooks: { agentStop: [otherHook, otherHook] } });
  assert.throws(() => mergeHooks({ version: 2 }, 'copilot'), /configuration version/);
});

test('Antigravity repair uses native flat and grouped events and preserves other settings', () => {
  const original = { custom: { Stop: [{ command: 'other' }] } };
  const executable = '/dev/doomer';
  const installed = mergeHooks(original, 'antigravity', executable);
  assert.deepEqual(installed.custom, original.custom);
  const group = Object.values(installed).find(value => value.PreInvocation);
  const handler = (event, timeout) => ({
    type: 'command', command: `${hookCommand('antigravity', executable)} --event=${event}`, timeout,
  });
  assert.deepEqual(group.PreInvocation, [handler('PreInvocation', 45)]);
  assert.deepEqual(group.PreToolUse, [{ matcher: '.*', hooks: [handler('PreToolUse', 25)] }]);
  assert.deepEqual(group.Stop, [handler('Stop', 60)]);
  group.enabled = false;
  assert.deepEqual(mergeHooks(installed, 'antigravity', executable), installed);
  group.Stop[0].command = 'unrelated';
  assert.throws(() => mergeHooks(installed, 'antigravity', executable), /another installer/);
});

test('Antigravity removal requires a checkout root and preserves other hook groups', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'doomer-agy-hook-removal-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await exec('git', ['init', '--quiet', repo]);
  await writeFile(join(repo, '.git', 'info', 'exclude'), '.agents/hooks.json\n.agents/hooks.json.*\n');
  const foreign = { custom: { Stop: [{ command: 'other' }] } };
  const config = JSON.stringify(mergeHooks(foreign, 'antigravity', '/bin/doomer'));
  const nested = join(repo, 'vendor', '.agents');
  await mkdir(nested, { recursive: true });
  const nestedHook = join(nested, 'hooks.json');
  await writeFile(nestedHook, config);
  await assert.rejects(removeHooks(nestedHook), /require a Git checkout root/);
  assert.equal(await readFile(nestedHook, 'utf8'), config);
  const project = join(repo, '.agents');
  await mkdir(project);
  const projectHook = join(project, 'hooks.json');
  await writeFile(projectHook, config);
  assert.deepEqual(await removeHooks(projectHook), { removed: true, codex: false });
  assert.deepEqual(JSON.parse(await readFile(projectHook)), foreign);
});

test('Antigravity diagnostics report a deleted recorded checkout without changing hook scope', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'doomer-agy-missing-checkout-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const names = ['DOOMER_HOME', 'DOOMER_DEV_INSTALL', 'DOOMER_HOOK_ROOT'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  Object.assign(process.env, { DOOMER_HOME: fixture, DOOMER_DEV_INSTALL: '0' });
  delete process.env.DOOMER_HOOK_ROOT;
  const file = join(fixture, 'deleted-repo', '.agents', 'hooks.json');
  await writeFile(join(fixture, 'state.json'), JSON.stringify({ hookFiles: [file] }));
  const executable = join(fixture, 'fake-doomer');
  await writeFile(executable, `#!${process.execPath}\nconsole.log('{"capabilities":{"watchAntigravityHooks":true}}');\n`, { mode: 0o755 });
  const diagnosis = await checkHooks('antigravity', executable);
  assert.equal(diagnosis.configured, false);
  const profile = diagnosis.profiles.find(profile => profile.file === file);
  assert.ok(profile);
  assert.match(profile.error, /Git checkout root/);
  await assert.rejects(installHooks('antigravity', executable), /Git checkout root/);
});

test('production and development hook slots stay stable across reinstalls', t => {
  const previous = process.env.DOOMER_DEV_INSTALL;
  t.after(() => { if (previous === undefined) delete process.env.DOOMER_DEV_INSTALL; else process.env.DOOMER_DEV_INSTALL = previous; });
  delete process.env.DOOMER_DEV_INSTALL;
  const prod = mergeHooks({}, 'codex', '/bin/doomer');
  process.env.DOOMER_DEV_INSTALL = '1';
  const both = mergeHooks(prod, 'codex', '/bin/doomer-dev');
  assert.deepEqual(both.hooks.Stop[0], prod.hooks.Stop[0]);
  assert.match(both.hooks.Stop[1].hooks[0].command, /--owner=doomer-node-dev/);
  assert.doesNotMatch(both.hooks.Stop[1].hooks[0].command, /--watch-root/);
  assert.deepEqual(mergeHooks(both, 'codex', '/bin/doomer-dev'), both);
  delete process.env.DOOMER_DEV_INSTALL;
  assert.deepEqual(mergeHooks(both, 'codex', '/bin/doomer'), both);
});


test('hooks ignore workspace overrides and remove obsolete saved roots', async t => {
  const home = await mkdtemp(join(tmpdir(), 'doomer-stable-hooks-'));
  const names = ['HOME', 'DOOMER_HOME', 'CODEX_HOME', 'DOOMER_HOOK_ROOT', 'DOOMER_DEV_INSTALL'];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
    await rm(home, { recursive: true, force: true });
  });
  Object.assign(process.env, { HOME: home, DOOMER_HOME: join(home, 'state'), CODEX_HOME: join(home, 'codex'), DOOMER_DEV_INSTALL: '0' });
  await mkdir(process.env.CODEX_HOME, { recursive: true });
  const settings = join(process.env.CODEX_HOME, 'hooks.json');
  await writeFile(settings, JSON.stringify({ trust: 'keep', permissions: { deny: ['dangerous'] } }));
  const native = join(home, 'fake-cli');
  await writeFile(native, `#!${process.execPath}\nconsole.log('{}');\n`, { mode: 0o755 });
  process.env.DOOMER_HOOK_ROOT = join(home, 'workspace-one');
  await mkdir(process.env.DOOMER_HOME, { recursive: true });
  await writeFile(join(process.env.DOOMER_HOME, 'state.json'), JSON.stringify({ hookRoot: '/obsolete' }));
  await installHooks('codex', native);
  const original = await readFile(settings, 'utf8');
  process.env.DOOMER_HOOK_ROOT = join(home, 'workspace-two');
  assert.equal((await installHooks('codex', native)).changed, false);
  assert.equal(await readFile(settings, 'utf8'), original);
  const state = JSON.parse(await readFile(join(process.env.DOOMER_HOME, 'state.json'), 'utf8'));
  assert.equal(state.hookRoot, undefined);
  assert.equal(JSON.parse(original).trust, 'keep');
  assert.doesNotMatch(JSON.parse(original).hooks.UserPromptSubmit[0].hooks[0].command, /watch-root|workspace-one|workspace-two/);
  assert.equal(JSON.parse(original).hooks.PreToolUse, undefined);
  await writeFile(native, '#!/bin/sh\nprintf \'%s\\n\' \'{"capabilities":{"watchCodexEditTargets":true}}\'\n');
  assert.equal((await checkHooks('codex', native)).configured, false);
  assert.equal((await installHooks('codex', native)).changed, true);
  const updated = JSON.parse(await readFile(settings, 'utf8'));
  assert.deepEqual(updated.hooks.PreToolUse, [{ hooks: [
    { type: 'command', command: hookCommand('codex', native), timeout: 25 },
  ] }]);
  assert.equal((await checkHooks('codex', native)).configured, true);
  assert.equal((await installHooks('codex', native)).changed, false);

  await writeFile(native, '#!/bin/sh\nexit 1\n');
  assert.equal((await checkHooks('codex', native)).editTargets, 'probe_failed');
  const failedProbe = await installHooks('codex', native);
  assert.equal(failedProbe.editTargets, 'probe_failed');
  assert.equal(failedProbe.changed, false);
  assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), updated);

  await writeFile(native, '#!/bin/sh\nprintf \'%s\\n\' \'{"capabilities":{}}\'\n');
  assert.equal((await checkHooks('codex', native)).editTargets, 'unsupported');
  assert.equal((await installHooks('codex', native)).changed, true);
  const downgraded = await readFile(settings, 'utf8');
  assert.equal(JSON.parse(downgraded).hooks.PreToolUse, undefined);
  assert.equal((await installHooks('codex', native)).changed, false);
  assert.equal(await readFile(settings, 'utf8'), downgraded);
});

test('existing account profiles are diagnosed and repaired without enrolling empty profiles', async t => {
  const home = await mkdtemp(join(tmpdir(), 'doomer-account-profiles-'));
  const names = ['HOME', 'DOOMER_HOME', 'CODEX_HOME', 'DOOMER_DEV_INSTALL'];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    await rm(home, {recursive:true, force:true});
  });
  Object.assign(process.env, {HOME:home, DOOMER_HOME:join(home,'state'), DOOMER_DEV_INSTALL:'0'});
  delete process.env.CODEX_HOME;
  const root = join(home, 'Library', 'Application Support', 'Codex Accounts', 'profiles');
  const profile = join(root, 'account-one', 'home', 'hooks.json');
  const empty = join(root, 'unused', 'home', 'hooks.json');
  await mkdir(join(root, 'account-one', 'home'), {recursive:true});
  await mkdir(join(root, 'unused', 'home'), {recursive:true});
  const old = {disableAllHooks:true, trust:'preserve', hooks:{Stop:[{hooks:[{type:'command',command:"'/bin/doomer' agent-hook --managed-task-adapter"},{type:'command',command:'echo unrelated'}]}]}};
  await writeFile(profile, JSON.stringify(old));

  const diagnosis = await checkHooks('codex', '/bin/doomer');
  assert.equal(diagnosis.configured, false);
  assert.ok(diagnosis.profiles.some(p => p.file === profile && !p.configured));
  assert.equal(await readFile(profile,'utf8'), JSON.stringify(old), 'diagnosis is read-only');
  const result = await installHooks('codex','/bin/doomer');
  assert.equal(result.profiles.length,2);
  const repaired = JSON.parse(await readFile(profile,'utf8'));
  assert.equal(repaired.disableAllHooks,true);
  assert.equal(repaired.trust,'preserve');
  assert.deepEqual(repaired.hooks.Stop[0],old.hooks.Stop[0]);
  assert.match(repaired.hooks.UserPromptSubmit[0].hooks[0].command,/watch agent/);
  await assert.rejects(readFile(empty), { code: 'ENOENT' });
  assert.equal((await installHooks('codex','/bin/doomer')).changed,false);
  assert.equal((await checkHooks('codex','/bin/doomer')).enabled,false);
  const state = JSON.parse(await readFile(join(home,'state','state.json'),'utf8'));
  assert.ok(state.hookFiles.includes(profile));
  process.env.CODEX_HOME = join(root,'account-one','home');
  assert.equal((await installHooks('codex','/bin/doomer')).profiles.length,2,'explicit profile and default are deduplicated');
});
