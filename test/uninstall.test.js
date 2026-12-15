import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,lstat,rm,readlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {entry,hash} from '../src/system.js';
import {exec} from './helpers.js';

async function fixture(t, codexDirectory = 'custom-codex') {
  const home=await mkdtemp(join(tmpdir(),'doomer-uninstall-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const managed=join(home,'managed');
  const bin=join(home,'.local','bin');
  const codex=join(home,codexDirectory);
  const claude=join(home,'.claude');
  for(const dir of [managed,bin,codex,claude,join(managed,'bin')])await mkdir(dir,{recursive:true});
  const runtime=join(managed,'runtime','bin','doomer.js');
  await mkdir(join(managed,'runtime','bin'),{recursive:true});await writeFile(runtime,'// manager');
  const native=join(bin,'doomer-2026.11.12.1');
  const audit=join(home,'stopped');
  await writeFile(native,`#!/usr/bin/env node\nconst fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');const args=process.argv.slice(2);
if(args.includes('codex-policy') && args.includes('--remove')){
  fs.appendFileSync(process.env.UNINSTALL_AUDIT + '.policies',process.env.CODEX_HOME+'\\n');
  console.log(JSON.stringify({removed:true,changed:true}));
  process.exit(0);
}
const get=k=>args[args.indexOf(k)+1];const dir=path.join(process.env.DOOMER_CONFIG_DIR,'watch',crypto.createHash('sha256').update(get('--api-url')+'\\0'+get('--profile')).digest('hex'));fs.writeFileSync(process.env.UNINSTALL_AUDIT,'stopped');fs.rmSync(path.join(dir,'process.json'),{force:true});\n`,{mode:0o755});
  const global=join(bin,'doomer');await symlink(native,global);
  const api='https://doomer.ai/api';const profile='node-codex';
  const watch=join(managed,'native-state','watch',hash(api+'\0'+profile));
  await mkdir(watch,{recursive:true});
  await writeFile(join(watch,'config.json'),JSON.stringify({api_url:api,profile}));
  await writeFile(join(watch,'process.json'),'{}');
  const hook=join(codex,'hooks.json');
  await writeFile(hook,JSON.stringify({permissions:{deny:['keep']},hooks:{Stop:[{hooks:[{command:'echo unrelated'},{command:'node hook --owner=doomer-node'}]}],PreToolUse:[{hooks:[{command:'node hook --owner=doomer-node'}]}]}}));
  const skill=join(home,'.agents','skills','doomer');await mkdir(skill,{recursive:true});
  await writeFile(join(skill,'SKILL.md'),'---\nname: doomer\n---\n');
  const codexSkill = join(codex, 'skills', 'doomer');
  if (codexSkill !== skill) {
    await mkdir(join(codex, 'skills'), { recursive: true });
    await symlink(skill, codexSkill);
  }
  const old=join(home,'.agents','skills','doomer-review');await mkdir(old);await writeFile(join(old,'SKILL.md'),'old skill');
  await writeFile(join(managed,'state.json'),JSON.stringify({version:1,runtime,native:{path:native,sha256:hash(await readFile(native))},executable:global,binaries:{[native]:hash(await readFile(native))},agents:['codex'],grants:[{scope:'global',api}],hookFiles:[hook]}));
  const env={...process.env,HOME:home,DOOMER_HOME:managed,DOOMER_DEV_INSTALL:'0',DOOMER_DEV_HOME:join(home,'dev-state'),CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude,UNINSTALL_AUDIT:audit,XDG_CONFIG_HOME:join(home,'.config'),APPDATA:join(home,'appdata'),DOOMER_CODEX_SOCKET:''};
  return {home,managed,global,native,hook,skill,old,audit,env,run:()=>exec(process.execPath,[entry,'uninstall','--json'],{env,cwd:home})};
}

test('uninstall stops watchers and removes only owned hooks, new skill, command and private data',async t=>{
  const f=await fixture(t);
  const result=JSON.parse((await f.run()).stdout);
  assert.equal(result.removedExecutable,f.global);assert.equal(result.removedData,true);
  await assert.rejects(lstat(f.managed),{code:'ENOENT'});await assert.rejects(lstat(f.global),{code:'ENOENT'});await assert.rejects(lstat(f.skill),{code:'ENOENT'});
  assert.equal(await readFile(f.audit,'utf8'),'stopped');
  const settings=JSON.parse(await readFile(f.hook));
  assert.deepEqual(settings.permissions,{deny:['keep']});
  assert.deepEqual(settings.hooks.Stop,[{hooks:[{command:'echo unrelated'}]}]);
  assert.equal(settings.hooks.PreToolUse,undefined);
  assert.equal(await readFile(join(f.old,'SKILL.md'),'utf8'),'old skill');
  assert.equal(JSON.parse((await f.run()).stdout).removedData,false,'repeat uninstall is safe');
});

test('uninstall reloads Codex with a custom profile named .agents', async t => {
  const f = await fixture(t, '.agents');
  const result = JSON.parse((await f.run()).stdout);
  assert.ok(result.removedHooks.includes(f.hook));
  assert.ok(result.codexReload);
  assert.deepEqual(JSON.parse(await readFile(f.hook)).hooks.Stop, [{ hooks: [{ command: 'echo unrelated' }] }]);
});

test('uninstall preserves a global command replaced by the user',async t=>{
  const f=await fixture(t);
  const replacement=join(f.home,'user-go-build');await writeFile(replacement,'user build');
  await rm(f.global);await symlink(replacement,f.global);
  const result=JSON.parse((await f.run()).stdout);
  assert.equal(result.preservedExecutable,f.global);
  assert.equal(await readlink(f.global),replacement);
  assert.equal(await readFile(replacement,'utf8'),'user build');
});

test('uninstall refuses to recursively delete an unrecognized data directory',async t=>{
  const home=await mkdtemp(join(tmpdir(),'doomer-not-owned-'));t.after(()=>rm(home,{recursive:true,force:true}));
  await writeFile(join(home,'keep'),'important');
  await assert.rejects(exec(process.execPath,[entry,'uninstall'],{env:{...process.env,DOOMER_HOME:home}}),/unrecognized installation directory/);
  assert.equal(await readFile(join(home,'keep'),'utf8'),'important');
});


test('either uninstall order preserves the other profile and removes the shared skill last', async t => {
  for (const devFirst of [true, false]) {
    const f = await fixture(t);
    const devHome = join(f.home, 'dev-state');
    const runtime = join(devHome, 'runtime', 'bin', 'doomer.js');
    const devBinary = join(f.home, '.local', 'bin', 'doomer-dev');
    await mkdir(join(devHome, 'runtime', 'bin'), { recursive: true });
    await writeFile(runtime, '// manager');
    await writeFile(devBinary, 'development binary');
    await writeFile(join(devHome, 'state.json'), JSON.stringify({ version: 1, runtime, native: { path: devBinary }, executable: devBinary, binaries: { [devBinary]: hash(await readFile(devBinary)) }, agents: ['codex'], grants: [], hookFiles: [f.hook] }));
    const config = JSON.parse(await readFile(f.hook));
    config.hooks.Stop.push({ hooks: [{ command: 'dev hook --owner=doomer-node-dev' }] });
    await writeFile(f.hook, JSON.stringify(config));
    const run = dev => exec(process.execPath, [entry, 'uninstall', '--json'], { env: { ...f.env, DOOMER_DEV_HOME: devHome, DOOMER_DEV_INSTALL: dev ? '1' : '0' }, cwd: f.home });
    await run(devFirst);
    assert.equal((await readFile(join(f.skill, 'SKILL.md'), 'utf8')).includes('name: doomer'), true);
    assert.equal((await lstat(devFirst ? f.global : devBinary)).isSymbolicLink(), devFirst);
    const remaining = JSON.stringify(JSON.parse(await readFile(f.hook)).hooks);
    assert.ok(remaining.includes(devFirst ? 'node hook --owner=doomer-node' : 'dev hook --owner=doomer-node-dev'));
    await run(!devFirst);
    await assert.rejects(lstat(f.skill), { code: 'ENOENT' });
    await assert.rejects(lstat(devBinary), { code: 'ENOENT' });
    await assert.rejects(lstat(f.global), { code: 'ENOENT' });
  }
});


test('permission teardown failure retains installation state for a retry', async t => {
  const f=await fixture(t);
  const settings=join(f.env.CLAUDE_CONFIG_DIR,'settings.json');
  await writeFile(settings,JSON.stringify({permissions:{allow:42},hooks:{}}));
  const statePath=join(f.managed,'state.json');
  const state=JSON.parse(await readFile(statePath));
  state.claudeReviewPermission={decision:'allow',file:settings,ownedRules:['owned']};
  await writeFile(statePath,JSON.stringify(state));
  const originalHooks = await readFile(f.hook, 'utf8');
  const originalClaude = await readFile(settings, 'utf8');
  await assert.rejects(f.run(),/Invalid Claude allow rules/);
  assert.deepEqual(JSON.parse(await readFile(statePath)),state);
  assert.equal(await readFile(f.hook, 'utf8'), originalHooks);
  assert.equal(await readFile(settings, 'utf8'), originalClaude);
  await assert.rejects(lstat(f.audit), { code: 'ENOENT' });
  assert.ok(await lstat(join(f.managed, 'uninstalling.json')));
  assert.ok(await lstat(f.global));
  assert.ok(await lstat(f.skill));
});

test('production uninstall removes its skills when development uses isolated skill paths', async t => {
  const f=await fixture(t);
  const devHome=join(f.home,'dev-state');
  const runtime=join(devHome,'runtime','doomer.js');
  const skill=join(f.home,'private-dev','skills','doomer');
  await mkdir(join(devHome,'runtime'),{recursive:true});await writeFile(runtime,'// manager');
  await mkdir(skill,{recursive:true});await writeFile(join(skill,'SKILL.md'),'---\nname: doomer\n---\nDevelopment');
  const dev={version:1,runtime,skillPaths:[skill]};
  await writeFile(join(devHome,'state.json'),JSON.stringify(dev));
  const result=JSON.parse((await exec(process.execPath,[entry,'uninstall','--json'],{env:{...f.env,DOOMER_DEV_HOME:devHome},cwd:f.home})).stdout);
  assert.ok(result.removedSkills.includes(f.skill));
  await assert.rejects(lstat(f.skill),{code:'ENOENT'});
  assert.equal(await readFile(join(skill,'SKILL.md'),'utf8'),'---\nname: doomer\n---\nDevelopment');
  assert.deepEqual(JSON.parse(await readFile(join(devHome,'state.json'))),dev);
});

test('uninstall finds owned Workshop hooks outside the receipt and ignores unrelated settings', async t => {
  const f = await fixture(t);
  const desktop = join(f.home,'.config','Doomer Developer','desktop');
  const workspace = join(desktop,'one','home');
  const unrelated = join(desktop,'two','home');
  for (const home of [workspace, unrelated]) await mkdir(home, {recursive:true});
  const file = join(workspace,'hooks.json');
  const config = {hooks:{Stop:[{hooks:[{command:'keep'}, {command:'doomer --agent=codex --owner=doomer-node'}]}]}};
  await writeFile(file, JSON.stringify(config));
  await writeFile(join(unrelated,'hooks.json'), '{');
  const result = JSON.parse((await f.run()).stdout);
  assert.ok(result.removedHooks.includes(file));
  assert.ok(result.codexReload.profiles.some(p => p.file === file));
  assert.deepEqual(JSON.parse(await readFile(file)).hooks.Stop[0].hooks, [{command:'keep'}]);
  assert.equal(await readFile(join(unrelated,'hooks.json'),'utf8'), '{');
});

test('uninstall reloads a normalized, ledger-only custom home with legacy Codex hooks', async t => {
  const f = await fixture(t);
  const previous = join(f.home, 'previous-custom');
  const hook = join(previous, 'hooks.json');
  await mkdir(previous);
  await writeFile(hook, await readFile(f.hook)); // Older commands have no --agent flag.
  const receipt = join(f.managed, 'state.json');
  const state = JSON.parse(await readFile(receipt));
  state.hookFiles.push(previous + '/./hooks.json', hook);
  await writeFile(receipt, JSON.stringify(state));
  const result = JSON.parse((await f.run()).stdout);
  assert.deepEqual(result.removedHooks, [f.hook, hook]);
  assert.deepEqual(result.codexReload.profiles.map(p => p.file), [f.hook, hook]);
  assert.deepEqual(JSON.parse(await readFile(hook)).hooks.Stop, [{hooks:[{command:'echo unrelated'}]}]);
});

test('uninstall cleans unrecorded policy-only Workshop homes and leaves dev-only profiles alone', async t => {
  const f = await fixture(t);
  const workshop = join(f.home,'.config','Doomer Developer','desktop','window','home');
  const dev = join(f.home,'.codex-dev');
  const unowned = join(f.home,'.codex-other');
  for (const home of [workshop, dev, unowned]) await mkdir(home, {recursive:true});
  for (const home of [workshop, dev]) await writeFile(join(home,'config.toml'), '# Doomer repository review authorization');
  await writeFile(join(dev,'hooks.json'), JSON.stringify({hooks:{Stop:[{hooks:[{command:'doomer --agent=codex --owner=doomer-node-dev'}]}]}}));
  await writeFile(join(unowned,'config.toml'), '# user settings');
  const result = JSON.parse((await f.run()).stdout);
  assert.equal(await readFile(f.audit+'.policies','utf8'), workshop+'\n');
  assert.deepEqual(result.codexPolicies.map(p => p.file), [join(workshop,'config.toml')]);
  assert.ok(result.codexReload.profiles.some(p => p.file === join(workshop,'hooks.json')));
  assert.match(await readFile(join(dev,'hooks.json'),'utf8'), /doomer-node-dev/);
  await assert.rejects(lstat(join(workshop,'hooks.json')), {code:'ENOENT'});
});

test('an unsafe Codex config retains the installer after cleaning other safe permissions', async t => {
  const f = await fixture(t);
  const target = join(f.home,'external.toml');
  const marker = '# Doomer repository review authorization';
  await writeFile(target, marker);
  const unsafe = join(f.env.CODEX_HOME,'config.toml');
  await symlink(target, unsafe);
  const safe = join(f.home,'.codex-work');
  await mkdir(safe);
  await writeFile(join(safe,'config.toml'), marker);
  await assert.rejects(f.run(), /Installation retained.*regular Codex config file/);
  assert.equal(await readFile(f.audit+'.policies','utf8'), safe+'\n');
  assert.equal(await readlink(unsafe),target);
  assert.equal(await readFile(target,'utf8'),marker);
  assert.ok(await lstat(join(f.managed,'state.json')));
  assert.ok(await lstat(f.global));
  assert.ok(await lstat(f.native));
});

test('an unsafe recorded hook retains the installer and does not strand other Codex hooks', async t => {
  const f = await fixture(t);
  const unsafe = join(f.home,'.codex-broken','hooks.json');
  const target = join(f.home,'external-hooks.json');
  const original = await readFile(f.hook,'utf8');
  await writeFile(target,original);
  await mkdir(join(f.home,'.codex-broken'));
  await symlink(target,unsafe);
  const receipt = join(f.managed,'state.json');
  const state = JSON.parse(await readFile(receipt));
  state.hookFiles.unshift(unsafe);
  await writeFile(receipt,JSON.stringify(state));
  await assert.rejects(f.run(), /Installation retained.*regular hook file/);
  assert.equal(await readlink(unsafe),target);
  assert.equal(await readFile(target,'utf8'),original);
  assert.deepEqual(JSON.parse(await readFile(f.hook)).hooks.Stop,[{hooks:[{command:'echo unrelated'}]}]);
  assert.ok(await lstat(receipt));
  assert.ok(await lstat(f.global));
  assert.ok(await lstat(f.native));
});
