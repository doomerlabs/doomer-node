import { isCancel, select } from '@clack/prompts';
import { lstat, realpath, readFile } from 'node:fs/promises';
import { paths, readState, otherState, changeState, exists, run, interactiveTerminal, hasInstaller } from './system.js';
import { doctorService } from './doctor-service.js';
import { dirname, join, resolve } from 'node:path';
import { codexHookFiles, recordedCodexHookFiles } from './codex-profiles.js';

export function validReviewerPolicy(policy) {
  return ['configured', 'declined', 'blocked', 'missing', 'migration_required', 'migration_pending'].includes(policy?.state);
}

export async function inspectReviewerPolicy(executable, options = {}, execute = run) {
  const state = await readState();
  const { api } = await doctorService({ explicit: options['api-url'], saved: state.api, cwd: options.cwd });
  if (!state.grants.some(g => g.api === api)) return { policies: [], activation: 'not_required' };
  const result = JSON.parse((await execute(executable,
    ['--api-url', api, 'watch', 'codex-policy', '--manager-home', paths().home],
    { timeout: 30000, maxBytes: 1024 * 1024, cwd: options.cwd, ...(options.codexHome ? { env: { ...process.env, CODEX_HOME: options.codexHome } } : {}) })).toString());
  if (!Array.isArray(result?.policies)) throw new Error('Go CLI does not support Codex reviewer policy setup; upgrade the native CLI.');
  if (result.error || !result.policies.every(validReviewerPolicy)) throw new Error(result.error || 'Invalid Codex reviewer policy data.');
  // Keep processing other homes, but never treat a successful empty response
  // for a granted service as confirmation of a reviewer policy.
  if (!result.policies.length) return { policies: [], activation: 'unverified',
    error: 'The CLI did not confirm a reviewer policy scope for this Codex home.' };
  return { policies: result.policies, activation: 'unverified' };
}

async function askReviewerPolicy(policy, pick) {
  console.error('Codex can submit assessments and finding decisions within your saved Doomer upload approval.');
  console.error('This adds a rule to Codex’s review settings and preserves your other rules.');
  if (policy.config_path) console.error(`Settings: ${policy.config_path}`);
  for (;;) {
    const choice = await pick({
      message: 'Allow Codex to handle Doomer reviews?',
      initialValue: 'allow',
      options: [
        { value: 'allow', label: 'Allow Doomer reviews' },
        { value: 'defer', label: 'Not now' },
        { value: 'decline', label: 'Don’t ask again' },
        { value: 'details', label: 'View exact changes' },
      ],
      output: process.stderr,
    });
    if (isCancel(choice) || choice === 'defer') return;
    if (choice !== 'details') return choice;
    console.error(policy.extra_policy);
    for (const change of policy.changes) console.error(change);
  }
}

function proposalDigest(policy) {
  if (policy.state === 'blocked' || !Array.isArray(policy.install_command)) return;
  const index = policy.install_command.indexOf('--proposal');
  return index >= 0 ? policy.install_command[index + 1] : undefined;
}

function matchesReviewedProposal(policies, digest) {
  if (typeof digest !== 'string' || !digest.trim()) return false;
  const pending = policies.filter(policy => !['configured', 'declined', 'blocked'].includes(policy.state));
  return (pending.length ? pending : policies).filter(policy => proposalDigest(policy) === digest).length === 1;
}

// The Go CLI resolves credentials and owns policy scope, merges and declines.
// Never infer reviewer authorization from upload approval or hook trust.
async function configureSingleReviewerPolicy(executable, options, pick = select, execute = run) {
  const inspect = () => inspectReviewerPolicy(executable, options, execute);
  let result = await inspect();
  let installedPolicy = false;
  const requestedDecision = options['reviewer-policy'];
  const digest = options['reviewer-policy-proposal'];
  if (requestedDecision && result.activation === 'not_required') throw new Error('Upload consent is required before deciding a reviewer policy; no decision was applied.');
  if (requestedDecision && !matchesReviewedProposal(result.policies, digest)) {
    throw new Error('Reviewer policy changed or has not been reviewed. Display the current proposal and pass its --reviewer-policy-proposal digest with the decision.');
  }
  if (!result.policies.length) return result;
  for (const policy of result.policies) {
    if (policy.state === 'blocked') {
      if (!options.json && typeof policy.action === 'string' && policy.action.trim()) (options.output || process.stderr).write(`${policy.action}\n`);
      continue;
    }
    if (policy.state === 'configured' || policy.state === 'declined') {
      if (!options.json) {
        const message = options['reviewer-policy']
          ? `Codex review permission is already ${policy.state === 'configured' ? 'approved' : 'declined'}; --reviewer-policy ${options['reviewer-policy']} was not applied to this policy.`
          : policy.state === 'configured'
            ? 'Codex review commands already approved; reusing saved permission.'
            : 'Codex review permission was previously declined; keeping your saved choice and skipping the prompt.';
        (options.output || process.stderr).write(`${message} (${policy.config_path || options.codexHome})\n`);
      }
      continue;
    }
    if (requestedDecision && proposalDigest(policy) !== digest) continue;
    let decision = requestedDecision;
    if (!decision && interactiveTerminal()) decision = await askReviewerPolicy(policy, pick);
    if (!decision) continue;
    // Only execute commands returned for the freshly inspected scope. The Go
    // command revalidates both consent and proposal before applying a decision.
    const command = decision === 'allow' ? policy.install_command : policy.decline_command;
    const expected = proposalDigest(policy);
    if (!['allow', 'decline'].includes(decision) || typeof expected !== 'string' || !expected.trim() ||
      !Array.isArray(command) || !command.every(arg => typeof arg === 'string') ||
      command.at(-4) !== '--proposal' || command.at(-3) !== expected ||
      command.at(-2) !== '--decision' || command.at(-1) !== decision ||
      await realpath(command[0]) !== await realpath(executable)) throw new Error('Invalid reviewer policy command.');
    await execute(command[0], command.slice(1), { timeout: 30000, maxBytes: 1024 * 1024, cwd: options.cwd, ...(options.codexHome ? { env: { ...process.env, CODEX_HOME: options.codexHome } } : {}) });
    if (decision === 'allow') installedPolicy = true;
  }
  result = await inspect();
  if (result.policies.some(policy => policy.state === 'configured') && installedPolicy) {
    await changeState(state => {
      state.codexPolicies ||= [];
      for (const policy of result.policies.filter(policy => policy.state === 'configured' && policy.config_path && policy.extra_policy)) {
        if (!state.codexPolicies.some(saved => saved.configPath === policy.config_path && saved.extraPolicy === policy.extra_policy)) {
          state.codexPolicies.push({ configPath: policy.config_path, extraPolicy: policy.extra_policy });
        }
      }
    });
  }
  return { ...result, action: 'Display pending proposals in full and obtain separate policy consent. An installed file is not proof of activation; reload the running Codex server and verify an ordinary permitted Doomer operation in that session.' };
}

async function collectReviewerPolicies(files, inspect) {
  const profiles = [];
  for (const file of files) {
    try {
      profiles.push({ file, ...await inspect(file) });
    } catch (error) {
      profiles.push({ file, policies: [], activation: 'unverified', error: error?.message || 'Reviewer policy inspection failed.' });
    }
  }
  return { policies: profiles.flatMap(p => p.policies), profiles, activation: 'unverified',
    ...(profiles.some(p => p.error) ? { error: profiles.filter(p => p.error).map(p => `${p.file}: ${p.error}`).join('; ') } : {}) };
}

export async function inspectReviewerPolicies(executable, options = {}, execute = run) {
  return collectReviewerPolicies(await codexHookFiles(), file =>
    inspectReviewerPolicy(executable, { ...options, codexHome: dirname(file) }, execute));
}

export async function configureReviewerPolicy(executable, options, pick = select, execute = run) {
  const configure = file => configureSingleReviewerPolicy(executable, { ...options, codexHome: dirname(file) }, pick, execute);
  if (!options['reviewer-policy']) return collectReviewerPolicies(await codexHookFiles(), configure);
  // A supplied digest authorizes one exact proposal, not every discovered home.
  // Inspect all homes before applying any decision so a stale digest changes none.
  const inspected = await inspectReviewerPolicies(executable, options, execute);
  if (inspected.profiles.every(p => p.activation === 'not_required')) throw new Error('Upload consent is required before deciding a reviewer policy; no decision was applied.');
  const digest = options['reviewer-policy-proposal'];
  const targets = inspected.profiles.filter(p => !p.error && matchesReviewedProposal(p.policies, digest));
  if (targets.length > 1) throw new Error('The reviewer proposal matched more than one Codex home. No decision was applied.');
  if (!targets.length) throw new Error([inspected.error, 'A matching reviewed proposal is required. Display the current proposal and pass its --reviewer-policy-proposal digest with the decision.'].filter(Boolean).join(' '));
  await configure(targets[0].file);
  return inspectReviewerPolicies(executable, options, execute);
}

// A setup interrupted before hooks were recorded can still leave a policy.
// The native CLI checks ownership offline against this manager's saved scopes.
export async function removeReviewerPolicies(state, execute = run) {
  const files = new Set([...recordedCodexHookFiles(state), ...await codexHookFiles({ policyRemoval: true }),
    ...(state.codexPolicies || []).map(policy => join(dirname(policy.configPath), 'hooks.json'))]
    .map(file => resolve(file)));
  const failures = [];
  const results = [];
  const other = await otherState();
  const otherActive = await hasInstaller(other);
  const shared = Object.keys(state.credentialDirs || {}).filter(service =>
    otherActive && other.credentialDirs?.[service] === state.credentialDirs[service]);
  for (const file of files) {
    const config = file.replace(/hooks\.json$/, 'config.toml');
    try {
      if (!await exists(config)) continue;
      if (!(await lstat(config)).isFile()) throw new Error('Expected a regular Codex config file.');
      if (!(await readFile(config, 'utf8')).includes('Doomer repository review authorization')) continue;
      if (!state.native?.path || !await exists(state.native.path)) throw new Error('Cannot remove Codex review permissions: installed CLI is missing.');
      const result = JSON.parse((await execute(state.native.path,
        ['watch', 'codex-policy', '--remove', '--manager-home', paths().home, ...shared.flatMap(service => ['--preserve-service', service])],
        { timeout: 30000, maxBytes: 1024 * 1024, env: { ...process.env, CODEX_HOME: dirname(file) } })).toString());
      if (result.removed !== true) throw new Error('CLI did not confirm Codex permission cleanup.');
      results.push({ file: config, ...result });
    } catch (error) {
      // Never follow a config symlink or let one unsafe profile strand others.
      failures.push(`${config}: ${error.message}`);
    }
  }
  if (failures.length) throw new Error(`Codex permission cleanup incomplete. Installation retained. ${failures.join('; ')}`);
  return results;
}
