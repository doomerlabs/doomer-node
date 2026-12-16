import test from 'node:test';
import assert from 'node:assert/strict';
import { installationGuidance, setupStep, shellQuote, managerCommand } from '../src/recovery.js';
import { formatSetup, formatDoctor } from '../src/doctor.js';
import { metadata } from '../src/system.js';

const installer = metadata.version.includes('-beta.') ? 'npx @doomerlabs/doomer@beta' : 'npx @doomerlabs/doomer';

const installed = () => ({ cli: true, ready: true, nativeStatus: 'available', commandInstalled: true, skill: 'installed', automaticReviews: true, onPath: true, globalCommand: '/tmp/bin/doomer', executable: '/tmp/bin/doomer', agents: ['codex'], hooks: [{ agent: 'codex', file: '/tmp/hooks.json', configured: true, enabled: true }] });

test('configured hooks do not imply upload consent or activation', () => {
  const state = installed();
  const result = installationGuidance(state, { api: 'https://service.example/api', uploadApproved: false });
  assert.equal(result.activation, 'unverified');
  assert.equal(result.reviewConfigured, false);
  assert.equal(result.issues[0].code, 'uploads_not_approved');
  assert.match(result.issues[0].command, /--api-url https:\/\/service.example\/api/);
  assert.doesNotMatch(result.issues[0].command, /--approve-uploads/);
  const approved = installationGuidance(state, { uploadApproved: true });
  assert.equal(approved.reviewConfigured, false, 'offline Doctor cannot confirm Codex policy');
  assert.equal(approved.reviewerAuthorization.policy, 'unverified');
  assert.equal(approved.activation, 'unverified');
  const text = formatSetup({ ...state, ...approved, codexReload: { restartRequired: true } });
  assert.match(text, /set up for Codex/);
  assert.match(text, /open \/hooks/);
  assert.match(text, /start a new session/);
  assert.match(text, /completed review confirms setup/);
  const optionalPath = installationGuidance({ ...state, onPath: false }, { uploadApproved: true });
  const both = formatSetup({ ...state, ...optionalPath, agents: ['claude', 'codex'], claudeReviewPermission: 'allow', codexReload: { reloaded: true } });
  assert.match(both, /1\. Open the repository you want reviewed in Claude Code or Codex\./);
  assert.match(both, /2\. In that session, open \/hooks/);
  assert.match(both, /3\. Ask your agent to make a small code change\./);
  assert.doesNotMatch(both, /Codex: start a new session/);
  assert.ok(both.indexOf('Optional for running') > both.indexOf('3. Ask your agent'));
  assert.doesNotMatch(formatSetup({ ...state, ...result }), /Get your first review/);
  const unapprovedClaude = { ...installed(), agents: ['claude'], hooks: [{ agent: 'claude', file: '/tmp/settings.json', configured: true, enabled: true }] };
  const unapprovedText = formatSetup({ ...unapprovedClaude, ...installationGuidance(unapprovedClaude, { uploadApproved: false }) });
  assert.match(unapprovedText, /Run: .*onboard .*--agent claude/);
  assert.match(unapprovedText, /Automatic reviews will not run/);
  assert.match(unapprovedText, /After approving uploads, open \/hooks/);
  assert.match(unapprovedText, /Claude Code: start a fresh session/);

});

test('setup and Doctor describe trust for the selected agents in a mixed Copilot installation', () => {
  const state = installed();
  state.agents.push('copilot');
  state.hooks.push({ agent: 'copilot', file: '/tmp/copilot/hooks/doomer-node.json', configured: true, enabled: true });
  const guidance = installationGuidance(state, { uploadApproved: true });
  assert.match(guidance.next, /Open \/hooks in Codex/);
  assert.match(guidance.next, /fresh Copilot session and follow its trust prompts/);
  const unapproved = installationGuidance(state, { uploadApproved: false });
  assert.equal(unapproved.reviewConfigured, false);
  const consent = unapproved.issues.find(issue => issue.code === 'uploads_not_approved');
  assert.ok(consent);
  assert.match(consent.command, /onboard.*--agent codex,copilot/);
  assert.doesNotMatch(consent.command, /--approve-uploads/);
  for (const result of [guidance, unapproved]) {
    const formatted = formatSetup({ ...state, ...result });
    assert.match(formatted, /open \/hooks in Codex/);
    assert.match(formatted, /GitHub Copilot CLI: follow its trust prompts|GitHub Copilot CLI: start a fresh session and follow its trust prompts/);
    assert.doesNotMatch(formatted, /Claude Code/);
  }
  const doctor = formatDoctor({ ...state, ...guidance }, { color: false });
  assert.match(doctor, /Open \/hooks in Codex/);
  assert.match(doctor, /fresh Copilot session and follow its trust prompts/);
  assert.doesNotMatch(doctor, /Claude Code/);
  const doctorWithoutConsent = formatDoctor({ ...state, ...unapproved }, { color: false });
  assert.ok(doctorWithoutConsent.includes(consent.message));
  assert.doesNotMatch(doctorWithoutConsent, /--approve-uploads|Claude Code/);
});

test('repair guidance distinguishes missing hooks, disabled hooks and invalid settings', () => {
  for (const [hook, code] of [
    [{ configured: false, enabled: true }, 'hooks_missing'],
    [{ configured: true, enabled: false }, 'hooks_disabled'],
    [{ configured: false, error: 'Invalid JSON' }, 'hook_config_invalid'],
  ]) {
    const state = installed();
    state.hooks = [{ agent: 'claude', file: '/tmp/settings.json', ...hook }];
    const issue = installationGuidance(state, { uploadApproved: true }).issues[0];
    assert.equal(issue.code, code);
    if (code === 'hooks_missing') assert.match(issue.command, /install-hooks .*--agent claude/);
    else assert.equal(issue.command, undefined, 'cannot silently repair invalid JSON or grant native trust');
  }
});

test('PATH collisions preserve working installation and suggest direct invocation', () => {
  const state = { ...installed(), onPath: false, globalCommand: "/tmp/a'b/doomer" };
  const issue = installationGuidance(state, { uploadApproved: true }).issues[0];
  assert.equal(issue.code, 'command_not_on_path');
  assert.equal(issue.command, undefined);
  assert.ok(issue.instruction.includes(shellQuote(state.globalCommand)));
});

test('setup failures retain their cause and offer a resumable action', async () => {
  const cause = new Error('download unavailable');
  await assert.rejects(setupStep('Installing the Go CLI', 'npx @doomerlabs/doomer onboard', async () => { throw cause; }), error => {
    assert.equal(error.cause, cause);
    assert.equal(error.code, 'setup_failed');
    assert.equal(error.recovery.command, 'npx @doomerlabs/doomer onboard');
    assert.match(error.message, /Installing the Go CLI failed: download unavailable/);
    return true;
  });
});


test('incompatible local binaries stay user-managed instead of looping through update', () => {
  const state = { ...installed(), automaticReviews: false, ready: false };
  const local = installationGuidance(state, { uploadApproved: true, localNative: true }).issues[0];
  assert.equal(local.code, 'cli_incompatible');
  assert.equal(local.command, undefined);
  assert.match(local.instruction, /Build a current CLI yourself/);
  assert.match(local.instruction, /DOOMER_NATIVE_BINARY/);
  assert.match(local.instruction, /onboard/);
  const release = installationGuidance(state, { uploadApproved: true, localNative: false }).issues[0];
  assert.ok(release.command.startsWith(`${installer} update `));
});


test('standalone setup offers opt-in automatic reviews without granting consent or selecting an agent', () => {
  for (const uploadApproved of [false, true]) {
    const state = { ...installed(), agents: [], hooks: [] };
    const guidance = installationGuidance(state, { api: 'https://service.example/api', uploadApproved });
    const action = guidance.enableAutomaticReviews;
    assert.ok(action.command.startsWith(`${installer} onboard `));
    assert.match(action.command, /--home/);
    assert.match(action.command, /--api-url https:\/\/service.example\/api/);
    assert.doesNotMatch(action.command, /--approve-uploads|--agent|--no-hooks/);
    assert.equal(guidance.activation, 'not_required');
    assert.equal(guidance.reviewConfigured, false);
    assert.match(action.instruction, /Upload approval alone does not select an agent/);
    if (uploadApproved) {
      assert.match(guidance.next, /Standalone Quick review is not supported/);
      assert.match(guidance.next, /Keep this installation hook-free/);
    }
    for (const format of [formatSetup, formatDoctor]) {
      const text = format({ ...state, ...guidance }, { color: false });
      assert.ok(text.includes('Enable automatic reviews:\n' + action.command));
      assert.match(text, /review upload permission/);
      assert.doesNotMatch(text, /set up for manual reviews/);
    }
  }
  assert.equal(installationGuidance(installed(), { uploadApproved: true }).enableAutomaticReviews, undefined);
});


test('recovery commands preserve the selected installer channel', () => {
  assert.ok(managerCommand('onboard').startsWith(`${installer} onboard `));
  assert.match(managerCommand('onboard', { channel: 'latest' }), /npx @doomerlabs\/doomer onboard/);
  assert.match(managerCommand('install-hooks', { channel: 'beta' }), /npx @doomerlabs\/doomer@beta install-hooks/);
  assert.throws(() => managerCommand('onboard', { channel: 'invalid' }), /Invalid installer channel/);
});


test('reviewer diagnostics distinguish consent, installed policy and unverified activation', () => {
  for (const [state, policy, issue] of [['configured','installed',undefined], ['missing','missing_or_outdated','reviewer_policy_missing'], ['declined','declined','reviewer_policy_declined'], ['migration_pending','missing_or_outdated','reviewer_policy_missing']]) {
    const result = installationGuidance({ ...installed(), codexReviewPolicy: { policies: [{state}], activation:'unverified' } }, {uploadApproved:true});
    assert.deepEqual(result.reviewerAuthorization, { uploadConsent:'approved', policy, activation:'unverified' });
    assert.equal(result.reviewConfigured, state === 'configured');
    assert.equal(result.issues[0]?.code, issue);
  }
});


test('mixed policy states preserve declines and offer repair for missing scopes',()=>{
 const result=installationGuidance({...installed(),codexReviewPolicy:{policies:[{state:'declined'},{state:'missing'}]}},{uploadApproved:true})
 assert.ok(result.issues.some(i=>i.code==='reviewer_policy_declined'&&!i.command))
 assert.ok(result.issues.some(i=>i.code==='reviewer_policy_missing'&&i.command.includes('onboard')))
 assert.equal(result.reviewerAuthorization.policy, 'missing_or_outdated')
 assert.match(result.issues.find(i=>i.code==='reviewer_policy_missing').instruction, /View exact changes.*--json/)
 assert.doesNotMatch(formatSetup({...installed(),...result}),/finding decisions and explanations approved/)
})

test('policy inspection errors do not infer missing scopes',()=>{
 const result=installationGuidance({...installed(),codexReviewPolicy:{error:'inspection failed',policies:[{state:'missing'},{state:'blocked',action:'Ask the administrator.'}]}},{uploadApproved:true})
 assert.equal(result.reviewerAuthorization.policy, 'unverified')
 assert.deepEqual(result.issues.map(i=>i.code), ['reviewer_policy_unavailable'])
 assert.equal(result.reviewConfigured, false)
})


test('invalid profile diagnostics name every affected file', () => {
  const result=installationGuidance({...installed(),hooks:[{agent:'codex',file:'/default/hooks.json',error:'invalid',profiles:[{file:'/one/hooks.json',error:'one invalid'},{file:'/two/hooks.json',error:'two invalid'}]}]},{uploadApproved:true});
  const errors=result.issues.filter(i=>i.code==='hook_config_invalid');
  assert.equal(errors.length,2);
  assert.match(errors[0].instruction,/\/one\/hooks.json/);
  assert.match(errors[1].instruction,/\/two\/hooks.json/);
});


test('aggregate errors retain a diagnostic if no profile supplied an error', () => {
  const result=installationGuidance({...installed(),hooks:[{agent:'codex',file:'/default/hooks.json',error:'unreadable',profiles:[{file:'/one/hooks.json',configured:false}]}]},{uploadApproved:true});
  assert.equal(result.issues.filter(i=>i.code==='hook_config_invalid').length,1);
  assert.match(result.issues[0].message,/unreadable/);
});


test('failed policy inspection requests a diagnostic retry rather than reinstallation', () => {
  const result=installationGuidance({...installed(),codexReviewPolicy:{error:'network blocked',policies:[]}},{uploadApproved:true});
  const issue=result.issues.find(i=>i.code==='reviewer_policy_unavailable');
  assert.match(issue.command,/ doctor /);
  assert.match(issue.instruction,/unknown, not missing/);
  assert.doesNotMatch(issue.command,/onboard/);
});

test('empty, failed and malformed policy scopes never count as installed', () => {
  const file = '/account/hooks.json';
  const state = installed();
  state.hooks[0].profiles = [{ file, configured: true }];
  for (const report of [
    { profiles: [] }, { policies: [] }, { profiles: [null] }, { profiles: 'invalid' },
    { profiles: [{ file }] }, { profiles: [{ file, policies: [] }] },
    { profiles: [{ file, policies: 'invalid' }] },
    { profiles: [{ file, policies: [null, { state: 'configured' }] }] },
    { profiles: [{ file, policies: [{ state: 'unknown' }] }] },
    { profiles: [{ file, error: 'could not read' }], policies: [{ state: 'configured' }] },
  ]) {
    state.codexReviewPolicy = report;
    const guidance = installationGuidance(state, { uploadApproved: true });
    assert.equal(guidance.reviewConfigured, false);
    assert.equal(guidance.reviewerAuthorization.policy, 'unverified');
    assert.equal(guidance.issues[0].code, 'reviewer_policy_unavailable');
    for (const format of [formatSetup, formatDoctor]) {
      const summary = format({ ...state, ...guidance }, { color: false });
      assert.doesNotMatch(summary, /review policy configured/);
    }
  }
});

test('each failed profile gets a diagnostic and saved declines remain visible', () => {
  const profiles = [
    { file: '/one/hooks.json', error: 'first failed', policies: [{ state: 'declined' }] },
    { file: '/two/hooks.json', error: 'second failed' },
    { file: '/other/hooks.json', policies: [{ state: 'configured' }] },
  ];
  const result = installationGuidance({ ...installed(), codexReviewPolicy: { profiles } }, { uploadApproved: true });
  assert.equal(result.reviewConfigured, false);
  const diagnostics = result.issues.filter(issue => issue.code === 'reviewer_policy_unavailable');
  assert.equal(diagnostics.length, 2);
  assert.ok(diagnostics.some(issue => issue.message.includes('/one/hooks.json: first failed')));
  assert.ok(diagnostics.some(issue => issue.message.includes('/two/hooks.json: second failed')));
  assert.ok(result.issues.some(issue => issue.code === 'reviewer_policy_declined'));
  for (const fallback of [[], [profiles[1]]]) {
    const codexReviewPolicy = { profiles: fallback, policies: [{ state: 'declined' }] };
    const guidance = installationGuidance({ ...installed(), codexReviewPolicy }, { uploadApproved: true });
    assert.ok(guidance.issues.some(i => i.code === 'reviewer_policy_declined'));
    assert.equal(guidance.reviewConfigured, false);
  }
});

test('blocked current policy displays its specific administrator action', () => {
  const action = 'Ask your Codex administrator to inspect guardian_policy_config.';
  const result = installationGuidance({
    ...installed(),
    codexReviewPolicy: { policies: [{ state: 'blocked', action }] },
  }, { uploadApproved: true });
  assert.equal(result.reviewerAuthorization.policy, 'blocked');
  assert.equal(result.reviewConfigured, false);
  assert.deepEqual(result.issues.map(({ code, instruction, command }) => [code, instruction, command]),
    [['reviewer_policy_blocked', action, undefined]]);
});

test('each profile keeps its own policy and reload status even when another profile failed inspection', () => {
  const file = '/account/hooks.json';
  const desktop = '/desktop/hooks.json';
  const action = 'Check the desktop administrator policy.';
  const state = installed();
  state.hooks[0].profiles = [{file, configured:true}, {file:desktop, configured:true}];
  state.codexReviewPolicy = {
    error: 'Account lookup failed',
    profiles: [
      { file, error:'Account lookup failed', policies:[] },
      { file:desktop, policies:[{state:'blocked',config_path:'/desktop/config.toml',action}] },
    ],
  };
  state.codexReload = { profiles:[{file, reloaded:true}, {file:desktop, reloaded:false}] };
  const result = installationGuidance(state, { uploadApproved:true });
  assert.equal(result.reviewerAuthorization.policy, 'unverified');
  assert.equal(result.reviewConfigured, false);
  const diagnostic = result.issues.find(issue => issue.code === 'reviewer_policy_unavailable');
  assert.ok(diagnostic, 'the failed home should have a diagnostic');
  assert.ok(diagnostic.message.includes(file));
  assert.match(diagnostic.command, /--verify-account/);
  assert.ok(result.issues.some(issue => issue.instruction === action && issue.message.includes('/desktop/config.toml')));
  for (const format of [formatSetup, formatDoctor]) {
    const text = format({...state, ...result}, { color:false });
    assert.match(text, /account\/hooks.json: .*review policy unverified.*reloaded/);
    assert.match(text, /desktop\/hooks.json: .*review policy blocked.*restart required/);
    assert.ok(text.includes(action));
  }
});
