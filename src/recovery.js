import { developmentInstall, paths, metadata } from './system.js';
import { agentLabels } from './hooks.js';
import { validReviewerPolicy } from './reviewer-policy.js';

export const shellQuote = value => /^[a-zA-Z0-9_./:@,=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

export function managerCommand(command, { agents = [], api, cliVersion, channel = metadata.version.includes('-beta.') ? 'beta' : 'latest' } = {}) {
  if (!['latest', 'beta'].includes(channel)) throw new Error('Invalid installer channel.');
  const args = ['npx', channel === 'beta' ? '@doomerlabs/doomer@beta' : '@doomerlabs/doomer', command, '--home', paths().home];
  if (agents.length) args.push('--agent', agents.join(','));
  if (cliVersion) args.push('--cli-version', cliVersion);
  if (api) args.push('--api-url', api);
  return `${developmentInstall() ? 'DOOMER_DEV_INSTALL=1 ' : ''}${args.map(shellQuote).join(' ')}`;
}

function reviewerPolicyEvidence(report) {
  const errors = [];
  const policies = [];
  const unknown = 'The CLI did not confirm a reviewer policy scope for this Codex home.';
  const profiles = Array.isArray(report.profiles) ? report.profiles : [];
  if (report.profiles !== undefined && !Array.isArray(report.profiles)) errors.push('Invalid Codex profile list.');
  for (const profile of profiles) {
    const entries = Array.isArray(profile?.policies) ? profile.policies : [];
    if (profile?.error || !entries.length || !entries.every(validReviewerPolicy)) {
      errors.push([profile?.file, profile?.error || unknown].filter(Boolean).join(': '));
      // A failed inspection cannot prove authorization or a missing decision.
      policies.push(...entries.filter(p => p?.state === 'declined'));
    } else policies.push(...entries);
  }
  if (!errors.length && report.error) errors.push(report.error);
  if (!policies.length) {
    const legacy = Array.isArray(report.policies) ? report.policies : [];
    if (!errors.length && (!legacy.length || !legacy.every(validReviewerPolicy))) errors.push(unknown);
    // Legacy callers may only provide a flat policy list. A failed flat
    // inspection has no verified scope, so only carry over saved declines.
    const failed = report.error && !profiles.length;
    policies.push(...legacy.filter(p => failed ? p?.state === 'declined' : validReviewerPolicy(p)));
  }
  return { policies, errors };
}

// Configuration, upload consent and native hook trust are separate decisions.
// A disk inspection cannot attest that a running agent has activated its hooks.
export function installationGuidance(result, { api, uploadApproved, localNative = false }) {
  const agents = result.hooks.map(h => h.agent);
  const issues = [];
  const add = (code, message, command, instruction) => issues.push({ code, message, ...(command ? { command } : {}), ...(instruction ? { instruction } : {}) });
  if (!result.cli || result.nativeStatus !== 'available' || !result.commandInstalled || result.skill !== 'installed') {
    add('installation_incomplete', 'The CLI or skill is missing or cannot run.', managerCommand('onboard', { agents, api }));
  } else if (agents.length && !result.automaticReviews) {
    if (developmentInstall() || localNative) {
      add('cli_incompatible', 'This local CLI does not support automatic review hooks.', null, `Build a current CLI yourself, set DOOMER_NATIVE_BINARY to that executable, then run ${managerCommand('onboard', { agents, api })}. The manager does not build development binaries.`);
    } else add('cli_incompatible', 'This CLI does not support automatic review hooks.', managerCommand('update'));
  }
  for (const hook of result.hooks) {
    if (hook.conflict) {
      add('hooks_conflict', hook.error, null, 'Inspect the two reported hook files and keep the configuration you intend to use.');
    } else if (hook.error) {
      const failures = (hook.profiles || []).filter(p => p.error);
      if (!failures.length) failures.push(hook);
      for (const profile of failures) add('hook_config_invalid', `${hook.agent} settings could not be read at ${profile.file}: ${profile.error}`, null, `Fix the settings file at ${profile.file}, then run ${managerCommand('install-hooks', { agents: [hook.agent] })}.`);
    }
    else if (!hook.configured) add('hooks_missing', `${hook.agent} hooks need repair in ${(hook.profiles || [hook]).filter(p => !p.configured).map(p => p.file).join(', ')}.`, managerCommand('install-hooks', { agents: [hook.agent] }));
    else if (!hook.enabled) add('hooks_disabled', `${hook.agent} hooks are disabled in agent settings.`, null, `Enable hooks in ${hook.agent}, then review and trust Doomer in /hooks.`);
  }
  // Offline Doctor intentionally skips account inspection. An absent report
  // leaves policy unverified without diagnosing a broken installation.
  const { policies, errors } = agents.includes('codex') && result.codexReviewPolicy
    ? reviewerPolicyEvidence(result.codexReviewPolicy) : { policies: [], errors: [] };
  const policyStates = policies.map(policy => policy.state);
  const policyNeedsDecision = policyStates.some(state => !['configured', 'declined', 'blocked'].includes(state));
  for (const error of errors) add('reviewer_policy_unavailable', `Reviewer policy inspection could not complete: ${error}`, managerCommand('doctor', { api }) + ' --verify-account', 'Authorization is unknown, not missing. Retry this read-only diagnostic with access to the configured service and credential files. Request normal sandbox permission if required. Do not reinstall or change permissions based on this inspection failure.');
  if (policyStates.includes('declined')) {
    add('reviewer_policy_declined', 'Codex reviewer authorization was declined.', null, 'The saved decline is preserved. Revisit that decision explicitly before enabling automatic review authorization.');
  }
  for (const policy of policies) {
    if (policy.state === 'blocked') {
      const scope = policy.config_path ? ` at ${policy.config_path}` : '';
      add('reviewer_policy_blocked', `Codex reviewer policy requires action${scope}.`, null, policy.action);
    }
  }
  if (policyNeedsDecision) {
    add('reviewer_policy_missing', 'Codex reviewer authorization needs a separate decision.', managerCommand('onboard', { agents, api }), 'Use “View exact changes” to inspect the policy before allowing it. The full proposal is also available with --json.');
  }
  if (!uploadApproved) add('uploads_not_approved', 'Source uploads are not approved for this service. Automatic reviews will not run.', managerCommand('onboard', { agents, api }), 'Review the upload prompt and approve only if you want reviews. Declining keeps uploads off.');
  if (!result.onPath && result.commandInstalled) add('command_not_on_path', 'Your shell does not select this Doomer installation.', null, `Add ${result.globalCommand.slice(0, Math.max(result.globalCommand.lastIndexOf('/'), result.globalCommand.lastIndexOf('\\')))} to the front of PATH, or use ${shellQuote(result.globalCommand)} directly.`);
  const activation = agents.length ? 'unverified' : 'not_required';
  const hookAgents = agents.filter(agent => agent !== 'copilot').map(agent => agentLabels[agent] || agent).join(' or ');
  const trust = [
    hookAgents && `Open /hooks in ${hookAgents} and review and trust the Doomer hooks. Start a new session if needed.`,
    agents.includes('copilot') && 'Start a fresh Copilot session and follow its trust prompts for the checkout.',
  ].filter(Boolean).join(' ');
  const next = issues.length ? `${issues[0].message} ${issues[0].command ? `Run: ${issues[0].command}. ` : ''}${issues[0].instruction || ''}`.trim()
    : agents.length ? `${trust} Give the agent a small coding task. A completed review verifies activation.`
    : 'No agent hooks were selected. Standalone Quick review is not supported. Keep this installation hook-free unless the user separately requests an agent.';
  const enableAutomaticReviews = agents.length ? undefined : {
    command: managerCommand('onboard', { api }),
    instruction: 'Optional only. No agent hooks were selected. Upload approval alone does not select an agent. Only if the user requests hooks, choose the requested agent, review upload permission, then review and trust its hooks.',
  };
  const reviewerAuthorization = {
    uploadConsent: uploadApproved ? 'approved' : 'not_approved',
    policy: !agents.includes('codex') ? 'not_required'
      : errors.length ? 'unverified'
      : policyStates.length && policyStates.every(state => state === 'configured') ? 'installed'
      : policyStates.includes('blocked') ? 'blocked'
      : policyNeedsDecision ? 'missing_or_outdated'
      : policyStates.includes('declined') ? 'declined' : 'unverified',
    activation: agents.includes('codex') ? 'unverified' : 'not_required',
  };
  const reviewConfigured = agents.length > 0 && result.ready && uploadApproved && ['installed', 'not_required'].includes(reviewerAuthorization.policy);
  return { issues, uploadApproved, activation, reviewerAuthorization, reviewConfigured, next, enableAutomaticReviews };
}

export class SetupError extends Error {
  constructor(step, cause, command) {
    super(`${step} failed: ${cause.message}`, { cause });
    this.code = 'setup_failed';
    this.recovery = { message: 'Fix the reported problem, then rerun setup. Completed steps can be reused.', command };
  }
}

export async function setupStep(step, command, action) {
  try { return await action(); }
  catch (error) { throw new SetupError(step, error, command); }
}
