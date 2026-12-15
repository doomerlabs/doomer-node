import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureReviewerPolicy, inspectReviewerPolicies, removeReviewerPolicies } from '../src/reviewer-policy.js';
import { isolateDesktopRoots } from './helpers.js';

test.beforeEach(isolateDesktopRoots);

test('a newly blocked proposal rejects an explicit decision, while diagnostic output is optional', async t => {
  const home = await mkdtemp(join(tmpdir(), 'blocked-policy-'));
  const keys = ['HOME', 'DOOMER_HOME', 'CODEX_HOME', 'USERPROFILE'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.DOOMER_HOME = home;
  process.env.CODEX_HOME = join(home, 'codex');
  const api = 'https://doomer.ai/api';
  await writeFile(join(home, 'state.json'), JSON.stringify({ api, grants: [{ api }] }));
  const action = 'Ask the Codex administrator to inspect guardian_policy_config.';
  const blocked = [{ state: 'blocked' }, { state: 'blocked', action }];
  const pending = { state: 'missing', install_command: [process.execPath, '--proposal', 'scope-digest', '--decision', 'allow'] };
  for (const [policies, reason] of [
    [[pending, pending], /matching reviewed proposal/],
    [[{ ...pending, decline_command: pending.install_command }], /Invalid reviewer policy command/],
    [[{ ...pending, decline_command: [process.execPath, '--proposal', 'other', '--decision', 'decline'] }], /Invalid reviewer policy command/],
  ]) {
    await assert.rejects(configureReviewerPolicy(process.execPath, {
      'api-url': api, 'reviewer-policy': 'decline', 'reviewer-policy-proposal': 'scope-digest',
    }, assert.fail, async (_exe, args) => {
      assert.equal(args.includes('--decision'), false);
      return Buffer.from(JSON.stringify({ policies }));
    }), reason);
  }
  let inspections = 0;
  const ask = () => assert.fail('blocked policy prompted for consent');
  const execute = async (_exe, args) => {
    assert.equal(args.includes('--decision'), false);
    return Buffer.from(JSON.stringify({ policies: inspections++ === 0 ? [pending] : blocked }));
  };
  await assert.rejects(configureReviewerPolicy(process.execPath, {
    'api-url': api, 'reviewer-policy': 'allow', 'reviewer-policy-proposal': 'scope-digest',
  }, ask, execute), /Reviewer policy changed/);
  inspections = 0;
  const configured = { ...pending, state: 'configured' };
  const replacement = { ...pending, install_command: [process.execPath, '--proposal', 'replacement-digest', '--decision', 'allow'] };
  await assert.rejects(configureReviewerPolicy(process.execPath, {
    'api-url': api, 'reviewer-policy': 'allow', 'reviewer-policy-proposal': 'scope-digest',
  }, ask, async (_exe, args) => {
    assert.equal(args.includes('--decision'), false);
    return Buffer.from(JSON.stringify({ policies: inspections++ === 0 ? [pending] : [configured, replacement] }));
  }), /Reviewer policy changed/);
  inspections = 1;
  let transcript = '';
  const output = { write: text => { transcript += text; } };
  await configureReviewerPolicy(process.execPath, { 'api-url': api, output }, ask, execute);
  assert.equal(transcript, `${action}\n`);
});

test('policy consent is separate, uses Go proposal commands, and preserves explicit declines', async t => {
  const home = await mkdtemp(join(tmpdir(), 'policy-'));
  const keys = ['HOME', 'USERPROFILE', 'DOOMER_HOME', 'CODEX_HOME', 'APPDATA', 'XDG_CONFIG_HOME'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { HOME:home, USERPROFILE:home, DOOMER_HOME:home, CODEX_HOME:join(home,'.codex'), APPDATA:home, XDG_CONFIG_HOME:home });
  t.after(async () => {
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    await rm(home, {recursive:true,force:true});
  });
  await writeFile(join(home,'state.json'), JSON.stringify({api:'https://doomer.ai/api',grants:[{scope:'global',api:'https://doomer.ai/api'}]}));
  let state = 'missing'; const calls=[];
  const execute = async (exe,args) => {
    calls.push(args);
    if (args.includes('--decision')) state=args.at(-1)==='allow' ? 'configured' : 'declined';
    return Buffer.from(JSON.stringify({policies:[{state,extra_policy:'exact scoped policy',changes:['preserve settings'],install_command:[process.execPath,'--proposal','scope-digest','--decision','allow'],decline_command:[process.execPath,'--proposal','scope-digest','--decision','decline']}],activation:'unverified'}));
  };
  const ask=()=>{throw new Error('noninteractive test must not prompt');};
  let result=await configureReviewerPolicy(process.execPath,{'approve-uploads':true,'api-url':'https://doomer.ai/api'},ask,execute);
  assert.equal(result.policies[0].state,'missing');
  assert.equal(calls.some(args=>args.includes('--decision')),false);
  await assert.rejects(configureReviewerPolicy(process.execPath,{'reviewer-policy':'allow','api-url':'https://doomer.ai/api'},ask,execute), /matching reviewed proposal/);
  assert.equal(calls.some(args=>args.includes('--decision')),false);
  await assert.rejects(configureReviewerPolicy(process.execPath,{'reviewer-policy':'allow','reviewer-policy-proposal':'stale','api-url':'https://doomer.ai/api'},ask,execute), /matching reviewed proposal/);
  result=await configureReviewerPolicy(process.execPath,{'reviewer-policy':'allow','reviewer-policy-proposal':'scope-digest','api-url':'https://doomer.ai/api'},ask,execute);
  assert.equal(result.policies[0].state,'configured'); assert.equal(result.activation,'unverified');
  let transcript = '';
  const output = { write: text => { transcript += text; } };
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', output }, ask, execute);
  assert.match(transcript, /Codex review commands already approved; reusing saved permission/);
  transcript = '';
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', json: true, output }, ask, execute);
  assert.equal(transcript, '');
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', 'reviewer-policy': 'decline', 'reviewer-policy-proposal': 'scope-digest', output }, ask, execute);
  assert.match(transcript, /already approved; --reviewer-policy decline was not applied/);
  assert.doesNotMatch(transcript, /reusing|skipping the prompt/);
  transcript = '';
  state='missing';
  await configureReviewerPolicy(process.execPath,{'reviewer-policy':'decline','reviewer-policy-proposal':'scope-digest','api-url':'https://doomer.ai/api'},ask,execute);
  const count=calls.filter(args=>args.includes('--decision')).length;
  await configureReviewerPolicy(process.execPath,{'reviewer-policy':'allow','reviewer-policy-proposal':'scope-digest','api-url':'https://doomer.ai/api',output},ask,execute);
  assert.match(transcript, /already declined; --reviewer-policy allow was not applied/);
  assert.doesNotMatch(transcript, /reusing|skipping the prompt/);
  transcript = '';
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', output }, ask, execute);
  assert.match(transcript, /Codex review permission was previously declined/);
  assert.doesNotMatch(transcript, /already approved/);
  transcript = '';
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', 'reviewer-policy': 'allow', 'reviewer-policy-proposal': 'scope-digest', json: true, output }, ask, execute);
  assert.equal(transcript, '');
  assert.equal(calls.filter(args=>args.includes('--decision')).length,count);
  transcript = '';
  const appliedScopes = [];
  const mixed = async (_exe, args) => {
    if (args.includes('--decision')) appliedScopes.push(args[args.indexOf('--scope') + 1]);
    const command = scope => [process.execPath, '--scope', scope, '--proposal', 'scope-digest', '--decision', 'allow'];
    return Buffer.from(JSON.stringify({ policies: [
      { state: 'declined', install_command: command('saved-decline') },
      { state: appliedScopes.includes('pending') ? 'configured' : 'missing', install_command: command('pending') },
    ] }));
  };
  await configureReviewerPolicy(process.execPath, { 'api-url': 'https://doomer.ai/api', 'reviewer-policy': 'allow', 'reviewer-policy-proposal': 'scope-digest', output }, ask, mixed);
  assert.deepEqual(appliedScopes, ['pending'], 'only the pending policy receives the decision; the saved decline is preserved');
  assert.match(transcript, /already declined; --reviewer-policy allow was not applied to this policy\./);
  assert.doesNotMatch(transcript, /was not applied\./);
  await writeFile(join(home,'state.json'), JSON.stringify({grants:[]}));
  await assert.rejects(configureReviewerPolicy(process.execPath,{'reviewer-policy':'allow','api-url':'https://doomer.ai/api'},ask,execute), /no decision was applied/);
});


test('policy diagnostics inspect each existing account profile without accepting decisions', async t => {
  const home = await mkdtemp(join(tmpdir(), 'profile-policy-'));
  const keys = ['HOME','DOOMER_HOME','CODEX_HOME'];
  const before = Object.fromEntries(keys.map(key => [key,process.env[key]]));
  t.after(async () => {
    for (const key of keys) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key];
    await rm(home,{recursive:true,force:true});
  });
  process.env.HOME = home;
  process.env.DOOMER_HOME = home;
  delete process.env.CODEX_HOME;
  await writeFile(join(home,'state.json'),JSON.stringify({api:'https://doomer.ai/api',grants:[{api:'https://doomer.ai/api'}]}));
  const profile = join(home,'Library','Application Support','Codex Accounts','profiles','one','home');
  await mkdir(profile,{recursive:true});
  await writeFile(join(profile,'config.toml'),'# Profile with no hooks yet');
  const homes=[];
  const result=await inspectReviewerPolicies(process.execPath,{'api-url':'https://doomer.ai/api'},async (_exe,args,options) => {
    assert.equal(args.includes('--decision'),false);
    homes.push(options.env.CODEX_HOME);
    return Buffer.from(JSON.stringify({policies:[{state:'configured'}]}));
  });
  assert.deepEqual(homes,[join(home,'.codex'),profile]);
  const empty = await inspectReviewerPolicies(process.execPath,{'api-url':'https://doomer.ai/api'},async (_exe,_args,options) =>
    Buffer.from(JSON.stringify({policies:options.env.CODEX_HOME === profile ? [] : [{state:'configured'}]})));
  assert.match(empty.error, /did not confirm/);
  assert.ok(empty.error.includes(profile));
  assert.equal(empty.profiles[0].error, undefined);
  assert.match(empty.profiles[1].error, /did not confirm/);
  assert.equal(empty.profiles[1].activation, 'unverified');
  assert.equal(empty.policies.length,1);
  assert.equal(result.policies.length,2);
  assert.equal(result.error,undefined);
  const decisions=[];
  const execute=async (_exe,args,options) => {
    const current=options.env.CODEX_HOME;
    if (args.includes('--decision')) decisions.push(current);
    const digest=current===profile ? 'profile-digest' : 'default-digest';
    return Buffer.from(JSON.stringify({policies:[{state:'missing',extra_policy:'scoped',changes:[],install_command:[process.execPath,'--proposal',digest,'--decision','allow']}]}));
  };
  const ask=()=>{throw new Error('must not prompt');};
  for (const policies of [[], [null], [{ state: 'unexpected' }], undefined]) {
    let transcript = '';
    const output = { write: text => { transcript += text; } };
    const inspect = async (_exe, args, options) => {
      assert.equal(args.includes('--decision'), false);
      return Buffer.from(JSON.stringify({ policies: options.env.CODEX_HOME === profile ? [{ state: 'declined' }] : policies }));
    };
    const configured = await configureReviewerPolicy(process.execPath, { 'api-url':'https://doomer.ai/api', output }, ask, inspect);
    assert.match(transcript, /previously declined/);
    assert.deepEqual(configured.policies, [{ state: 'declined' }]);
    if (policies?.length === 0) assert.match(configured.error, /did not confirm/);
    else assert.match(configured.error, /policy/);
    await assert.rejects(configureReviewerPolicy(process.execPath, {
      'api-url': 'https://doomer.ai/api', 'reviewer-policy': 'allow', 'reviewer-policy-proposal': 'stale',
    }, ask, inspect), /matching reviewed proposal/);
  }
  await assert.rejects(configureReviewerPolicy(process.execPath,{'api-url':'https://doomer.ai/api','reviewer-policy':'allow','reviewer-policy-proposal':'stale'},ask,execute),/matching reviewed proposal/);
  assert.deepEqual(decisions,[]);
  await assert.rejects(configureReviewerPolicy(process.execPath,{'api-url':'https://doomer.ai/api','reviewer-policy':'allow','reviewer-policy-proposal':'profile-digest'},ask,async (_exe,args) => {
    assert.equal(args.includes('--decision'), false);
    return Buffer.from(JSON.stringify({policies:[{state:'missing',install_command:[process.execPath,'--proposal','profile-digest']}]}));
  }),/more than one Codex home/);
  await configureReviewerPolicy(process.execPath,{'api-url':'https://doomer.ai/api','reviewer-policy':'allow','reviewer-policy-proposal':'profile-digest'},ask,execute);
  assert.deepEqual(decisions,[profile], 'explicit consent targets only the matching profile');
  const partial=await configureReviewerPolicy(process.execPath,{'api-url':'https://doomer.ai/api','reviewer-policy':'allow','reviewer-policy-proposal':'profile-digest'},ask,async (exe,args,options) => {
    if (options.env.CODEX_HOME !== profile) throw new Error('other profile unavailable');
    return execute(exe,args,options);
  });
  assert.deepEqual(decisions,[profile,profile]);
  assert.match(partial.error,/other profile unavailable/);
  await assert.rejects(configureReviewerPolicy(process.execPath,{'api-url':'https://doomer.ai/api','reviewer-policy':'allow','reviewer-policy-proposal':'profile-digest'},ask,async () => {throw new Error('policy inspection unavailable');}),/policy inspection unavailable/);
});


test('uninstall removes Codex scopes offline through the recorded native CLI', async t => {
  const home=await mkdtemp(join(tmpdir(),'remove-policy-'));
  const keys=['HOME','DOOMER_HOME','CODEX_HOME','DOOMER_DEV_HOME'];
  const before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  t.after(async()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];await rm(home,{recursive:true,force:true});});
  process.env.HOME=home;process.env.DOOMER_HOME=join(home,'manager');process.env.CODEX_HOME=join(home,'.codex');process.env.DOOMER_DEV_HOME=join(home,'dev');
  await mkdir(process.env.CODEX_HOME,{recursive:true});
  await writeFile(join(process.env.CODEX_HOME,'config.toml'),'# Doomer repository review authorization');
  const state={native:{path:process.execPath},hookFiles:[join(process.env.CODEX_HOME,'hooks.json')],credentialDirs:{'https://doomer.ai/api':'/prod'}};
  const calls=[];
  const result=await removeReviewerPolicies(state,async(exe,args,options)=>{calls.push({exe,args,options});return Buffer.from('{"removed":true,"changed":true}');});
  assert.equal(result.length,1);assert.equal(calls[0].exe,process.execPath);
  assert.deepEqual(calls[0].args,['watch','codex-policy','--remove','--manager-home',process.env.DOOMER_HOME]);
  assert.equal(calls[0].options.env.CODEX_HOME,process.env.CODEX_HOME);
  await assert.rejects(removeReviewerPolicies(state,async()=>Buffer.from('{}')),/did not confirm/);
});
