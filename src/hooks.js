import { homedir } from 'node:os';
import { basename, join, dirname, resolve, isAbsolute } from 'node:path';
import { readFile, readdir, lstat, realpath } from 'node:fs/promises';
import { atomicWrite, quote, readJSON, readState, locked, paths, nativePath, changeState, developmentInstall, run } from './system.js';
import { supportsCopilot, supportsAntigravity } from './native.js';

export const agentLabels = { claude: 'Claude Code', codex: 'Codex', copilot: 'GitHub Copilot CLI', antigravity: 'Antigravity CLI' };
export const agents = Object.keys(agentLabels);
const antigravityTimeouts = { PreInvocation: 45, PreToolUse: 25, Stop: 60 };
const antigravityHome = () => join(homedir(), '.gemini', 'config');
const antigravityProjectPath = file => basename(file) === 'hooks.json' && basename(dirname(file)) === '.agents';
const copilotHookFilename = 'doomer-node.json';
const copilotTimeouts = { userPromptSubmitted: 45, preToolUse: 25, postToolUse: 10, agentStop: 60, sessionEnd: 15 };
export const events = ['UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd', 'PermissionDenied', 'PreToolUse'];
export const eventsFor = (agent, editTargets = false) => ['UserPromptSubmit', 'Stop',
  ...(agent === 'codex' ? ['Interrupt', ...(editTargets ? ['PreToolUse'] : [])] : ['SessionEnd', 'PermissionDenied'])];
const retiredEvents = ['PostToolUse', 'PostToolUseFailure'];
const timeouts = { UserPromptSubmit: 45, Stop: 60, Interrupt: 15, SessionEnd: 15, PermissionDenied: 5, PreToolUse: 25 };
const marker = () => developmentInstall() ? '--owner=doomer-node-dev' : '--owner=doomer-node';
export function hookFile(agent) {
  if (agent === 'claude') return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
  if (agent === 'codex') return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json');
  if (agent === 'copilot') return join(copilotHome(), 'hooks', copilotHookFilename);
  if (agent === 'antigravity') return join(antigravityHome(), 'hooks.json');
  throw new Error(`Unsupported agent ${agent}. Choose claude, codex, copilot, or antigravity.`);
}

const copilotHome = () => resolve(process.env.COPILOT_HOME || join(homedir(), '.copilot'));
export const agentSkillPath = agent => join(agent === 'copilot' ? copilotHome() : dirname(hookFile(agent)), 'skills', 'doomer');
// Update existing Codex Accounts profiles as well as the invoking environment.
// Empty profiles are not enrolled merely because their directory exists.
export async function hookFiles(agent) {
  const files = [hookFile(agent)];
  if (agent === 'copilot') {
    const { hookFiles: recorded = [] } = await readState();
    const copilot = recorded.filter(file => typeof file === 'string' && isAbsolute(file) &&
      basename(file) === copilotHookFilename && basename(dirname(file)) === 'hooks');
    return copilot.length ? [...new Set(copilot)] : files;
  }
  if (agent === 'antigravity') {
    const { hookFiles: recorded = [] } = await readState();
    const profiles = [];
    for (const file of recorded) {
      if (typeof file !== 'string' || !isAbsolute(file)) continue;
      if (file === files[0]) profiles.push(file);
      else if (antigravityProjectPath(file) && file !== resolve(hookFile('codex'))) profiles.push(file);
    }
    return profiles.length ? [...new Set(profiles)] : files;
  }
  if (agent !== 'codex') return files;
  const candidates = [join(homedir(), '.codex', 'hooks.json')];
  const root = join(homedir(), 'Library', 'Application Support', 'Codex Accounts', 'profiles');
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const entry of entries) {
    if (entry.isDirectory()) candidates.push(join(root, entry.name, 'home', 'hooks.json'));
  }
  for (const file of candidates) {
    if (files.includes(file)) continue;
    let content;
    try {
      if (!(await lstat(file)).isFile()) continue;
      content = await readFile(file, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    // Include malformed existing Doomer files so diagnostics report them and
    // repair refuses to overwrite them, rather than silently skipping a profile.
    if (content.includes(marker()) || content.includes('--managed-task-adapter')) files.push(file);
  }
  return files;
}

async function antigravityCheckout(file) {
  if (!antigravityProjectPath(file)) throw new Error(`Invalid Antigravity hook location: ${file}`);
  const directory = dirname(dirname(file));
  const repo = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { timeout: 5000 })
    .then(out => out.toString().trim(), () => '');
  if (!repo || await realpath(repo) !== await realpath(directory)) {
    throw new Error(`Antigravity project hooks require a Git checkout root: ${file}`);
  }
  for (const path of [dirname(file), file]) {
    try {
      const info = await lstat(path);
      if (path === file ? !info.isFile() : !info.isDirectory()) throw new Error(`Antigravity project hooks require a local directory and a regular file: ${path}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return directory;
}

async function requireIgnoredAntigravityHook(file) {
  if (file === hookFile('antigravity')) return;
  const directory = await antigravityCheckout(file);
  const relative = '.agents/hooks.json';
  for (const path of [relative, relative + '.before-doomer-node-copy']) {
    try { await run('git', ['-C', directory, 'check-ignore', '--quiet', '--', path]); }
    catch { throw new Error(`Git must ignore the local Antigravity hook and its backups: ${file}`); }
  }
}

async function requireIgnoredProjectHook(file) {
  const hooks = dirname(file);
  const github = dirname(hooks);
  if (basename(hooks) !== 'hooks' || basename(github) !== '.github' || basename(file) !== copilotHookFilename) return;
  for (const path of [github, hooks, file]) {
    try {
      const info = await lstat(path);
      if (path === file ? !info.isFile() : !info.isDirectory()) throw new Error(`Copilot project hooks require local directories and a regular file: ${path}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const relative = `.github/hooks/${copilotHookFilename}`;
  for (const path of [relative, relative + '.before-doomer-node-copy']) {
    try { await run('git', ['-C', dirname(github), 'check-ignore', '--quiet', '--', path]); }
    catch { throw new Error(`Git must ignore the local Copilot hook and its backups: ${file}`); }
  }
}

export function hookCommand(agent, executable = nativePath()) {
  if (process.platform === 'win32') {
    if (/["%\r\n]/.test(executable)) throw new Error('Unsupported characters in Windows installation path');
    if (/["%\r\n]/.test(paths().home)) throw new Error('Unsupported characters in state path');
    return `"${executable}" watch agent --agent=${agent} ${marker()} --manager-home="${paths().home}"`;
  }
  return `${quote(executable)} watch agent --agent=${agent} ${marker()} --manager-home=${quote(paths().home)}`;
}
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function validate(config, copilot = false) {
  if (!object(config) || (config.hooks !== undefined && !object(config.hooks))) throw new Error('Invalid hook settings; existing configuration was not changed.');
  if (copilot) {
    if (config.version !== undefined && config.version !== 1) throw new Error('Unsupported Copilot hook configuration version.');
    for (const event of Object.keys(copilotTimeouts)) {
      const entries = config.hooks?.[event];
      if (entries !== undefined && (!Array.isArray(entries) || entries.some(entry => !object(entry)))) throw new Error(`Invalid ${event} Copilot hooks.`);
    }
    return;
  }
  for (const event of [...events, ...retiredEvents]) {
    const groups = config.hooks?.[event] || [];
    if (!Array.isArray(groups) || groups.some(g => !object(g) || !Array.isArray(g.hooks) || g.hooks.some(h => !object(h)))) {
      throw new Error(`Invalid ${event} hook settings; existing configuration was not changed.`);
    }
  }
}
const owned = handler => typeof handler.command === 'string' && handler.command.split(/\s+/).includes(marker());

export function globalSkillPaths() {
  return [...new Set([join(homedir(), '.agents', 'skills', 'doomer'),
    ...['claude', 'codex'].map(agentSkillPath)])];
}

export function withoutOwnedHooks(config, copilot = false) {
  validate(config, copilot);
  const next = structuredClone(config);
  if (!next.hooks) return next;
  for (const event of copilot ? Object.keys(copilotTimeouts) : [...events, ...retiredEvents]) {
    if (!next.hooks[event]) continue;
    const kept = copilot ? next.hooks[event].filter(handler => !owned(handler))
      : next.hooks[event].map(group => ({...group, hooks:group.hooks.filter(handler => !owned(handler))})).filter(group => group.hooks.length);
    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return next;
}

const antigravityGroup = () => marker().slice('--owner='.length);

function antigravityHandlers(config, name = antigravityGroup()) {
  if (!object(config)) throw new Error('Invalid Antigravity hook settings.');
  const group = config[name];
  if (group === undefined) return {};
  if (!object(group) || ('enabled' in group && typeof group.enabled !== 'boolean') ||
      Object.keys(group).some(key => key !== 'enabled' && !Object.hasOwn(antigravityTimeouts, key))) {
    throw new Error(`Invalid Antigravity hook group ${name}.`);
  }
  return Object.fromEntries(Object.keys(antigravityTimeouts).map(event => {
    const entries = group[event] ?? [];
    if (!Array.isArray(entries) || entries.some(entry => !object(entry) || (event === 'PreToolUse' &&
      (!Array.isArray(entry.hooks) || entry.hooks.some(handler => !object(handler)))))) {
      throw new Error(`Invalid Antigravity ${event} hooks.`);
    }
    return [event, event === 'PreToolUse' ? entries.flatMap(entry => entry.hooks) : entries];
  }));
}

function withoutAntigravityHooks(config) {
  if (Object.values(antigravityHandlers(config)).flat().some(handler => !owned(handler))) {
    throw new Error('Antigravity hook group contains a command owned by another installer.');
  }
  const next = { ...config };
  delete next[antigravityGroup()];
  return next;
}

export async function removeHooks(file, codex = false) {
  // Read first: an absent configuration is a no-op, not a directory to create.
  let original;
  try { original = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return { removed: false }; throw error; }
  const antigravity = !codex && (file === hookFile('antigravity') || antigravityProjectPath(file));
  if (antigravity) {
    if (!Object.hasOwn(JSON.parse(original), antigravityGroup())) return { removed: false };
    await requireIgnoredAntigravityHook(file);
  }
  await requireIgnoredProjectHook(file);
  return locked(file, async () => {
    original = await readFile(file, 'utf8');
    const config = JSON.parse(original);
    const next = antigravity ? withoutAntigravityHooks(config) : withoutOwnedHooks(config, basename(file) === copilotHookFilename);
    if (JSON.stringify(next) === JSON.stringify(config)) return { removed: false };
    if (antigravity) await requireIgnoredAntigravityHook(file);
    const removedCodex = codex || (basename(file) === 'hooks.json' && !antigravity &&
      [...events, ...retiredEvents].some(event => {
        const groups = config.hooks?.[event];
        return Array.isArray(groups) && groups.some(group =>
          group.hooks.some(hook => owned(hook) && hook.command.split(/\s+/).includes('--agent=codex')));
      }));
    await atomicWrite(`${file}.before-doomer-node-uninstall-${Date.now()}`, original);
    await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
    return { removed: true, codex: removedCodex };
  });
}

export function mergeHooks(config, agent, executable = nativePath(), editTargets = false) {
  if (agent === 'antigravity') {
    withoutAntigravityHooks(config);
    const group = Object.fromEntries(Object.entries(antigravityTimeouts).map(([event, timeout]) => {
      const handler = { type: 'command', command: `${hookCommand(agent, executable)} --event=${event}`, timeout };
      return [event, event === 'PreToolUse' ? [{ matcher: '.*', hooks: [handler] }] : [handler]];
    }));
    const enabled = config[antigravityGroup()]?.enabled;
    if (enabled !== undefined) group.enabled = enabled;
    return { ...config, [antigravityGroup()]: group };
  }
  if (agent === 'copilot') {
    validate(config, true);
    const next = structuredClone(config);
    next.version = 1;
    next.hooks ??= {};
    for (const [event, timeoutSec] of Object.entries(copilotTimeouts)) {
      const existing = next.hooks[event] || [];
      const position = existing.findIndex(owned);
      const entries = existing.filter(handler => !owned(handler));
      entries.splice(position < 0 ? entries.length : position, 0,
        { type: 'command', command: `${hookCommand(agent, executable)} --event=${event}`, timeoutSec });
      next.hooks[event] = entries;
    }
    return next;
  }
  validate(config);
  const next = structuredClone(config);
  next.hooks ??= {};
  for (const event of [...events, ...retiredEvents]) {
    if (event === 'PreToolUse' && editTargets === null) continue;
    const kept = (next.hooks[event] || []).map(group => ({ ...group, hooks: group.hooks.filter(h => !owned(h)) })).filter(g => g.hooks.length);
    if (!eventsFor(agent, editTargets).includes(event)) {
      if (kept.length) next.hooks[event] = kept;
      else delete next.hooks[event];
      continue;
    }
    const handler = { type: 'command', command: hookCommand(agent, executable), timeout: timeouts[event] };
    if (agent === 'codex' && event !== 'PreToolUse') handler.statusMessage = `${developmentInstall() ? 'Doomer development' : 'Doomer'}: ${event === 'UserPromptSubmit' ? 'start watch' : 'stop watch'}`;
    // Keep production before development so reinstalling either profile does
    // not change the other's positional trust key in Codex.
    const other = developmentInstall() ? '--owner=doomer-node' : '--owner=doomer-node-dev';
    const otherIndex = kept.findIndex(group => group.hooks.some(h => typeof h.command === 'string' && h.command.split(/\s+/).includes(other)));
    const index = otherIndex < 0 ? kept.length : otherIndex + (developmentInstall() ? 1 : 0);
    const group = event === 'PermissionDenied' ? { matcher: 'Bash', hooks: [handler] } : { hooks: [handler] };
    kept.splice(index, 0, group);
    next.hooks[event] = kept;
  }
  return next;
}
async function installHookFile(agent, executable, file, editTargets) {
  if (agent === 'copilot') await requireIgnoredProjectHook(file);
  if (agent === 'antigravity') await requireIgnoredAntigravityHook(file);
  await changeState(state => { delete state.hookRoot; state.hookFiles = [...new Set([...(state.hookFiles || []), file])]; });
  return locked(file, async () => {
    let original;
    try { original = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const next = mergeHooks(original === undefined ? {} : JSON.parse(original), agent, executable, editTargets);
    const content = `${JSON.stringify(next, null, 2)}\n`;
    if (original === content) return { agent, file, changed: false };
    if (original !== undefined) await atomicWrite(`${file}.before-doomer-node-${Date.now()}`, original);
    await atomicWrite(file, content);
    return { agent, file, changed: true };
  });
}
async function checkHookFile(agent, executable, file, editTargets) {
  try {
    if (agent === 'antigravity' && file !== hookFile(agent)) await antigravityCheckout(file);
    const config = await readJSON(file, {});
    if (agent === 'antigravity') {
      const handlers = antigravityHandlers(config);
      const command = hookCommand(agent, executable);
      const group = config[antigravityGroup()];
      const ownedGroup = Object.values(handlers).flat().some(owned);
      const otherGroup = [config['doomer-node'], config['doomer-node-dev']].filter(value => value && value !== group)
        .some(value => value.enabled !== false && JSON.stringify(value).includes(' --agent=antigravity '));
      const configured = Object.entries(antigravityTimeouts).every(([event, timeout]) =>
        handlers[event]?.length === 1 && handlers[event][0].type === 'command' &&
        handlers[event][0].timeout === timeout && handlers[event][0].command === `${command} --event=${event}`) &&
        group?.PreToolUse.length === 1 && group.PreToolUse[0].matcher === '.*';
      return { agent, file, configured, enabled: group?.enabled !== false, ownedGroup, otherGroup, activation: 'unverified' };
    }
    validate(config, agent === 'copilot');
    const command = hookCommand(agent, executable);
    const configured = agent === 'copilot'
      ? config.version === 1 && Object.entries(copilotTimeouts).every(([event, timeoutSec]) =>
        (config.hooks?.[event] || []).some(h => h.type === 'command' && h.command === `${command} --event=${event}`
          && h.timeoutSec === timeoutSec && !h.matcher && h.async !== true))
      : eventsFor(agent, editTargets).every(event => (config.hooks?.[event] || []).some(group => {
      const matches = event === 'PermissionDenied' ? group.matcher === 'Bash' : !group.matcher || group.matcher === '.*';
      return matches && group.hooks.some(h => h.type === 'command' && h.command === command && h.async !== true);
    }));
    return { agent, file, configured, enabled: config.disableAllHooks !== true, activation: 'unverified' };
  } catch (error) { return { agent, file, configured: false, error: error.message }; }
}

// The manager also supports older pinned CLI releases that lack this hook.
async function supportsEditTargets(agent, executable) {
  if (agent !== 'codex') return false;
  try {
    const output = await run(executable, ['runtime-info'], { timeout: 5000, maxBytes: 16384 });
    return JSON.parse(output.toString()).capabilities?.watchCodexEditTargets === true;
  } catch { return null; }
}

function editTargetStatus(agent, editTargets) {
  if (agent !== 'codex') return {};
  return { editTargets: editTargets === null ? 'probe_failed' : editTargets ? 'supported' : 'unsupported' };
}

export async function installHooks(agent, executable = nativePath()) {
  if (agent === 'antigravity' && !await supportsAntigravity(executable)) throw new Error('Antigravity hooks require a newer Doomer CLI with Antigravity support.');
  if (agent === 'copilot' && !await supportsCopilot(executable)) throw new Error('GitHub Copilot hooks require a newer Doomer CLI with Copilot support.');
  const editTargets = await supportsEditTargets(agent, executable);
  const files = await hookFiles(agent);
  if (agent === 'antigravity') {
    for (const file of files) await requireIgnoredAntigravityHook(file);
  }
  const results = [];
  for (const file of files) results.push(await installHookFile(agent, executable, file, editTargets));
  return { agent, file: results[0].file, changed: results.some(result => result.changed), profiles: results, ...editTargetStatus(agent, editTargets) };
}

export async function checkHooks(agent, executable = nativePath(), directory) {
  if (agent === 'antigravity' && !await supportsAntigravity(executable)) {
    return { agent, file: hookFile(agent), configured: false, activation: 'unverified',
      error: 'Antigravity hooks require a newer Doomer CLI with Antigravity support.' };
  }
  if (agent === 'copilot' && !await supportsCopilot(executable)) {
    return { agent, file: hookFile(agent), configured: false, activation: 'unverified',
      error: 'GitHub Copilot hooks require a newer Doomer CLI with Copilot support.' };
  }
  const editTargets = await supportsEditTargets(agent, executable);
  const profiles = [];
  let files = await hookFiles(agent);
  if (agent === 'copilot' && directory !== undefined) {
    const user = hookFile(agent);
    const repo = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { timeout: 5000 }).then(out => out.toString().trim(), () => '');
    const project = repo && join(repo, '.github', 'hooks', copilotHookFilename);
    const present = file => lstat(file).then(() => true, error => error.code !== 'ENOENT');
    const projectPresent = project && (files.includes(project) || await present(project));
    const userPresent = await present(user);
    files = projectPresent ? (userPresent ? [user, project] : [project]) : [user];
  }
  if (agent === 'antigravity' && directory !== undefined) {
    const repo = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { timeout: 5000 }).then(out => out.toString().trim(), () => '');
    const user = hookFile(agent);
    const project = repo && join(repo, '.agents', 'hooks.json');
    const candidates = [user, project].filter(Boolean);
    const present = [];
    for (const file of candidates) {
      if (files.includes(file) || await lstat(file).then(() => true, error => error.code !== 'ENOENT')) present.push(file);
    }
    files = present.length ? present : [user];
  }
  for (const file of files) profiles.push(await checkHookFile(agent, executable, file, editTargets));
  if (agent === 'copilot' && directory !== undefined && profiles.filter(profile => profile.configured).length > 1) {
    return { agent, file: profiles[0].file, profiles, configured: false, activation: 'unverified', conflict: true,
      error: 'Doomer hooks are configured in both the Copilot profile and this checkout. Keep one set for this session.' };
  }
  if (agent === 'antigravity' && directory !== undefined) {
    const active = profiles.filter(profile => profile.enabled && profile.ownedGroup);
    const competing = profiles.some(profile => profile.otherGroup);
    const conflict = active.length > 1 || (active.length > 0 && competing);
    const selected = active[0] || profiles.find(profile => profile.ownedGroup) || profiles[0];
    return { ...selected, configured: selected.configured && !conflict, profiles, conflict,
      ...(conflict ? { error: 'Multiple Doomer hook groups are active in this Antigravity checkout. Keep one installation per session.' } : {}) };
  }
  return { agent, file: profiles[0].file, configured: profiles.every(p => p.configured),
    enabled: profiles.every(p => p.enabled !== false), activation: 'unverified', profiles, ...editTargetStatus(agent, editTargets),
    ...(profiles.find(p => p.error) ? { error: profiles.find(p => p.error).error } : {}) };
}
