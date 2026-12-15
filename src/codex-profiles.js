import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { developmentInstall, readState } from './system.js';

const defaultHome = () => join(homedir(), '.codex');
export const codexHome = () => resolve(process.env.CODEX_HOME || defaultHome());

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function checkCodexHookPath(file) {
  const stat = await info(file);
  if (stat && !stat.isFile()) throw new Error(`Expected a regular hook file at ${file}.`);
}

// Probe only recognized profile layouts. Never read an account's auth file.
async function profileHomes() {
  const roots = new Set([join(homedir(), 'Library', 'Application Support'), join(homedir(), '.config'),
    ...[process.env.XDG_CONFIG_HOME, process.env.APPDATA].filter(path => path && isAbsolute(path))]);
  const homes = [defaultHome()];
  for (const name of await subdirectories(homedir())) {
    if (/^\.codex[-_]/.test(name)) homes.push(join(homedir(), name));
  }
  for (const root of roots) {
    for (const [app, layout] of [['Codex Accounts', 'profiles'], ['Doomer Developer', 'desktop']]) {
      const base = join(root, app);
      if (!(await info(base))?.isDirectory()) continue;
      const profiles = join(base, layout);
      if ((await info(profiles))?.isDirectory()) {
        for (const name of await subdirectories(profiles)) homes.push(join(profiles, name, 'home'));
      }
      if (app === 'Codex Accounts') homes.push(join(base, 'original-runtime'));
    }
  }
  return homes;
}

async function subdirectories(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

async function initialized(home, hook) {
  if (hook || (await info(join(home, 'config.toml')))?.isFile() ||
      (await info(join(home, 'sessions')))?.isDirectory()) return true;
  // A backup of a login alone doesn't establish an alternate Codex runtime.
  if (dirname(home) === homedir() && /^\.codex[-_]/.test(basename(home))) return false;
  const auth = await info(join(home, 'auth.json'));
  return auth?.isFile() || auth?.isSymbolicLink();
}

function hasOwnedCommand(text, dev, requireCodex) {
  let hooks;
  try { hooks = JSON.parse(text)?.hooks; } catch { return false; }
  const owner = dev ? '--owner=doomer-node-dev' : '--owner=doomer-node';
  return Object.values(hooks || {}).some(groups => Array.isArray(groups) && groups.some(group =>
    Array.isArray(group?.hooks) && group.hooks.some(handler => {
      const args = typeof handler?.command === 'string' ? handler.command.split(/\s+/) : [];
      return args.includes(owner) && (!requireCodex || args.includes('--agent=codex'));
    })));
}

// Keep discovery aligned with native npm-setup. The invoking home is explicit,
// even when new. A previously used custom home must still have our Codex hook.
export async function codexHookFiles({ ownedOnly = false } = {}) {
  const active = codexHome();
  const files = [join(active, 'hooks.json')];
  const seen = new Set([await realpath(active).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return active;
  })]);
  const dev = developmentInstall();
  async function add(home, recorded) {
    if (!(await info(home))?.isDirectory()) return;
    const identity = await realpath(home);
    if (seen.has(identity)) return;
    const file = join(home, 'hooks.json');
    const hook = await info(file);
    const text = hook?.isFile() ? await readFile(file, 'utf8') : '';
    if (recorded || dev || ownedOnly) {
      if (!hasOwnedCommand(text, dev, dev || recorded)) return;
    } else {
      if (!await initialized(home, hook)) return;
      if (hasOwnedCommand(text, true, false) && !hasOwnedCommand(text, false, false)) return;
    }
    seen.add(identity);
    files.push(file);
  }
  for (const home of await profileHomes()) await add(home, false);
  const state = await readState();
  for (const file of state.hookFiles || []) {
    if (typeof file === 'string' && isAbsolute(file) && basename(file) === 'hooks.json') {
      await add(dirname(file), true);
    }
  }
  return files;
}
