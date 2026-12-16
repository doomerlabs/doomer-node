# Doomer Node CLI

The management CLI for Doomer. npm package: `@doomerlabs/doomer`.
The globally installed `doomer` executable is the Go CLI. This npm package runs
as `npx @doomerlabs/doomer` to manage it. The Go CLI handles filesystem watching, source
capture, uploads, and Quick reviews. The site, old installer, and `doomer-review`
skill remain separate.

## Antigravity CLI

Run `npx @doomerlabs/doomer onboard --agent antigravity`, then open a
fresh `agy` session and check `/hooks`. For one Git checkout, add
`--antigravity-project-hooks` when onboarding from that checkout.

During onboarding you can approve Doomer's result, assessment, and finding
commands for the active review. In noninteractive setup use
`--antigravity-review-permission allow` to make that choice explicitly.
Antigravity can still ask before a review command connects to the watcher
outside its terminal sandbox. Doomer's upload approval and Antigravity's
workspace trust are separate.

Run `npx @doomerlabs/doomer doctor --repo /path/to/checkout` to check the
installation. Use `doctor --test-session` for a live hook and watcher test
that sends no source.


## Install

Requires Node.js 22+, npm, and Git. Initial supported hosts: macOS and Linux.
Run setup in the environment where your agent edits code.

Set `DOOMER_API_URL=http://localhost:3000/api` before setup and before launching
your agent to default a development environment to the local service. Selection
order is `--api-url`, `DOOMER_API_URL`, the saved endpoint, then
`https://doomer.ai/api`. Upload approval remains specific to the service.
Already running watchers retain their original endpoint; revoke that endpoint
before switching if you want them stopped.

```sh
npx @doomerlabs/doomer install
```

Select the agents you want to use or choose `--no-hooks` to install without automatic reviews. Setup then performs these steps.

1. Downloads and verifies the native Go CLI. Go installs the CLI and configures the selected agents.
2. Replaces `~/.local/bin/doomer` with a link to the Go CLI, backing up an existing
   command. Add `~/.local/bin` to `PATH` if absent.
3. Adds the global skill through the official skills CLI, equivalent to
   `npx skills add 'doomerlabs/skills#d0a77b22994221f03f486d22b8eca54681777090' --skill doomer --global`. Skills.sh counts
   come from that CLI's telemetry; user telemetry settings are respected.
4. Installs hooks for selected agents, preserving unrelated settings and hooks and backing
   up original configuration files.
5. Offers global source-upload approval separately: “Allow Doomer reviews to
   upload source snapshots to Doomer (https://doomer.ai)?”

After setup, the summary identifies the selected agents and whether source uploads are approved. Open `/hooks` in each agent to review and trust Doomer. Start a new session if the hooks have not loaded, then give the agent a small coding task. Doomer reviews the changes automatically; a completed review verifies activation. Declining upload approval exits setup for automatic reviews.

The stable installer follows the stable CLI channel by default. The beta installer
downloads the exact Go CLI beta pinned by its package. Both verify the archive
checksum and install versioned executables beside a
`~/.local/bin/doomer` symlink, for
example `doomer-2026.11.12.1`. Updates atomically switch the symlink, so running
watches finish on the old executable while new watches use the new one.
For a development build, set `DOOMER_NATIVE_BINARY` to the Go executable you
built. In the default profile, the installer saves local builds as
`~/.local/bin/doomer-dev` and points `doomer` at that file. In explicit
development mode (`DOOMER_DEV_INSTALL=1`), only `doomer-dev` is replaced;
production `doomer` is preserved. These profiles cannot both own the same local
build: keep production on a released binary before adding development mode.

Automatic reviews require a Go CLI with the foreground `watch` command and
`watch agent`. An older release may support manual reviews while doctor
reports automatic reviews unavailable. Use a compatible released CLI, or an
explicitly selected candidate for authorized source testing.

In a terminal, install and onboard display a checkbox picker. Detected agents
are checked on the first run, and later runs preselect the previous selection.
Use the arrow keys to move and Space or Enter to switch an agent on or off.
Press Enter on the Continue row to confirm the listed agents. Turn all agents
off to install without automatic review hooks. A hook-free install can be ready
even though Quick review is unavailable. Approval to upload source does not
select an agent or authorize enabling hooks later.

Without a terminal, setup uses the previous selection or detected agents. If
neither is available, specify an agent or use `--no-hooks`. Setup with hooks
requires existing upload approval or an explicit `--approve-uploads` flag.
Use explicit flags to make scripted installs independent of detection:

```sh
npx @doomerlabs/doomer install --agent claude,codex --approve-uploads
npx @doomerlabs/doomer install --agent copilot --approve-uploads
npx @doomerlabs/doomer install --no-hooks
```

When interactive setup needs upload approval, **Open browser** lets you sign in
and approve uploads so reviews appear in your Doomer account. The terminal
prints the approval link and code, which you can use from another device over
SSH. **No, exit setup** cancels onboarding. Native reviewer permissions remain a
separate decision.

For headless setup, a human can add `--approve-uploads` to authorize all Doomer
review uploads to the configured service, across repositories and agents. The
flag approves uploads without connecting a new account. Agents must not supply
approval flags without the user's authorization. Native hook trust is always
user managed.

The installer pins a reviewed skill commit in `src/skill-source.js`; it does not
follow a moving feature branch. Update that pin only alongside onboarding
validation. Registry installation requires this package to be published.
For local testing from this checkout, point `DOOMER_NATIVE_BINARY` at the matching
Go build and run the installer in a disposable home:

```sh
npx . install
# Or run your current source directly:
node bin/doomer.js install
```

## Installed the skill directly?

```sh
npx skills add 'doomerlabs/skills#d0a77b22994221f03f486d22b8eca54681777090' --skill doomer --global
npx @doomerlabs/doomer onboard
```

Onboarding recognizes the existing global skill, installs the persistent CLI
if needed, and finishes hook setup. No files need to be committed to a project.
A global skill alone does not guarantee invocation; enabled, trusted hooks do
the work independently of skill discovery.

## Reviews

```sh
doomer review
doomer review --base origin/main --format json
doomer review --wait none
doomer review get REVIEW_ID --workspace
```

Run reviews directly with the installed Go CLI, `doomer`. The Node manager
only installs and configures Doomer; it does not run or delegate reviews.
Use `doomer review --help` for review options, upload permission, and result handling.

## Diagnose setup

Run `npx @doomerlabs/doomer doctor` from the affected checkout for a readable diagnosis. This includes native diagnostics when a compatible installed executable is available and still shows installer checks when the executable is missing. For a native-only install, run `doomer doctor --no-upload`. Diagnosis does not send a support report. Use `--verify-account` with the npm manager when you want remote reviewer authorization checked. `--json` includes structured `issues`, `next`, `uploadApproved` and `activation`. `ready` means installed configuration; it does not prove hook trust, upload consent or a completed review.

Setup, upload approval, revoke, and doctor select the service the watcher would use in the current
directory: `--api-url`, the nearest `.doomer.env`, `DOOMER_API_URL`, the saved
service, then the default. It prints the selected service and its source;
JSON includes `api`, `apiSource`, and `apiConfigFile` for a directory setting.
Directory settings are read as literal data without executing `.envrc` or
printing credentials. A nearer `.doomer.env` replaces farther ancestor settings. Invalid or unreadable
settings produce an actionable doctor issue and prevent authorization changes.

Missing CLI or skill: rerun `onboard`. Missing hooks: run `install-hooks --agent codex` (or `claude`). Disabled hooks or invalid settings: follow the reported settings-file action; repair preserves those user choices. PATH conflicts: use the reported absolute executable or fix PATH instead of reinstalling. Missing upload approval: rerun `onboard` and review the consent prompt. Setup errors name the failed step and provide a command to resume after fixing it.

For an expired account login, use `doomer login --device` for the same service and profile. For unavailable or rate-limited service, retain any review ID and retry later. Never report a failed request as a completed review. `doomer support bundle` saves local diagnostics; `--upload` explicitly shares them.

## Hooks and maintenance

To move from the beta installer to stable, run `npx @doomerlabs/doomer@latest update`.
The update refreshes the manager, CLI and skill together. An explicit
`--cli-version` pin survives the update.

```sh
npx @doomerlabs/doomer doctor --json
npx @doomerlabs/doomer install-hooks --agent claude,codex
npx @doomerlabs/doomer refresh-hooks
npx @doomerlabs/doomer update
npx @doomerlabs/doomer revoke
```

Hooks use global Claude `settings.json`, Codex `hooks.json`, and Copilot CLI's
`hooks/doomer-node.json`, respecting `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and
`COPILOT_HOME` respectively. They call the persistent CLI by absolute
path, independent of `PATH` and skill discovery. They execute the Go binary
directly using `watch agent`; Node is only used for management commands.
The Go hook reads saved upload approvals. It uses `DOOMER_API_URL` and
`DOOMER_TOKEN` from the agent environment when set, and reads the account
credentials from the service-specific configuration directory saved during onboarding:

- `UserPromptSubmit` starts a watcher for the agent session and turn.
  For Codex Quick, the starting scope is the current checkout or plain directory.
  `PreToolUse` registers additional approved checkouts, including nested Git
  worktrees, when it recognizes an edit target. An indirect script with hidden
  targets needs the hook's explicit registration step before it writes.
  Concurrent edits in the same checkout can still enter the same review.
- The watcher keeps snapshots, pending requests, and results in memory. It does
  not create runtime JSON, PID files, lock directories, or disk upload caches.
- Codex starts Quick with the pre-answer `watch results` call. A permission
  denial ends review handling for that turn. The agent continues the task and
  reports incomplete coverage once. `Stop` ends Quick without reopening the
  answer to collect another assessment. Codex `Interrupt` and Claude
  `SessionEnd` also stop their watches.
- Linux watchers use abstract Unix sockets with no filesystem entry. macOS uses
  temporary socket endpoints that are removed when the watcher exits.

You can also run `doomer watch /path/to/workspace` directly. It watches until you
stop it with Ctrl+C or SIGTERM and prints review results as JSON.

Copilot starts the watcher on prompt submission, registers edit targets before
tools run, and delivers review instructions after a successful tool call.
Its `agentStop` hook checks pending review work and `sessionEnd` cleans up.
Start a fresh Copilot CLI session after setup. Local Copilot testing requires a
matching Go build that advertises `watchCopilotHooks` in `runtime-info`.
For a checkout-only development setup, run `onboard --agent copilot
--copilot-project-hooks` inside the test checkout. Doomer writes the hook to
`.github/hooks/doomer-node.json` and excludes it and its backups through Git's
local exclude file. Launch Copilot as usual in that checkout and review the
workspace trust prompt. The existing Doomer manager can reuse its saved upload
approval for the same service. `update` and `install-hooks --agent copilot`
repair the recorded hook locations, including checkout-only installations.

Clean trees with no diff do not submit reviews. Review changed hooks and
manage trust in the agent's native controls. Setup prints each Codex hook path
and asks the corresponding local server to reload through its Unix control
socket. The request uses `config/batchWrite` with empty edits and
`reloadUserConfig: true`. It leaves settings and trust decisions unchanged.
`refresh-hooks` repeats the request for profiles with installed Doomer hooks.
It skips unrelated profiles and reports when there is nothing to reload.
The CLI identifies each
profile that still needs a session restart. `DOOMER_CODEX_SOCKET` overrides
the control socket for the invoking profile only.

Missing approval, timeouts, and failures mean review coverage is incomplete.
A ready review does not certify that the agent addressed every finding.

`doctor` inspects the actual skill, executable, and hooks. It reports saved
configuration separately from unverified native activation. `install-hooks`
repairs this Node CLI's hooks. When adding Claude to a hook-free installation,
run `update` afterward to install its agent-specific skill without granting uploads.
`update` uses the Go release selected by the running npm package, then Go refreshes
the skill through the upstream skills CLI and repairs configured hooks as needed.
`revoke` removes saved upload permission for the configured service, not hosted
reviews. Legacy repository-specific approvals retain their original scope;
onboard again to accept the new global permission.

## Uninstall

```sh
npx @doomerlabs/doomer uninstall
```

From an unpublished checkout, use `node bin/doomer.js uninstall` or package it
with `npm pack` and run `npx --yes ./doomerlabs-doomer-VERSION.tgz uninstall`.

Uninstall disables the managed hooks, stops its native watchers, removes the
global `doomer` link when it still points to a managed executable, removes the
selected installation's `doomer` skills, and deletes its private runtimes,
source snapshots, saved upload grants, and local installation state. Skills
actually shared with another installation are retained; isolated development
skills and hooks are left alone. It removes manager-owned Claude permission
rules and exact recognized or recorded Codex authorization blocks. Customized
or shared Codex policy is preserved and reported. Permission-cleanup failures
retain the installation state and CLI so cleanup can be retried.

Credentials inside the manager home are deleted with that home. External login
credentials (for example, a separate `DOOMER_CONFIG_DIR`) are preserved; uninstall
does not revoke account sessions on the server. It does not remove hosted reviews,
the old `doomer-review` skill, unrelated agent settings, or recovery backups.
If you replaced the global command yourself, uninstall reports and preserves
that replacement. Uninstall asks each affected local Codex server to reload
and identifies profiles that need a restart.

Installed binaries, saved approvals, credentials, and manager versions live in
`${XDG_DATA_HOME:-~/.local/share}/doomer-node`. `DOOMER_HOME` changes this root;
`DOOMER_BIN_DIR` changes the command directory. Old manager versions and backups
are retained for recovery; turn state and source snapshots stay in memory. The old CLI's state is separate. Its `prepare`,
`task`, and `agent-hook` commands are not implemented here: keep legacy skills
and hooks on their original private runtime until retiring them.

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```

The `ws` runtime dependency provides the Unix-socket WebSocket connection to
Codex. There are no package install scripts. Tests use temporary Git repositories,
agent settings, mock Codex WebSocket servers, and fake npm/native executables. They do not upload to
the live service or alter your CLI. npm and skills.sh provide their own metrics;
no additional Doomer installation telemetry is implemented yet. Live-service and
native-agent acceptance testing remain release checks.

Depot runs package checks and the pinned shared `doomerlabs/agent-e2e` runner
on main pushes and pull requests. Test credentials stay in Doppler
`doomer/test`. GitHub Actions handles only numeric release tags, publishing through
npm trusted publishing after verifying Depot checks and the tested tarball.
See [npm publishing](docs/npm-publishing.md) for setup and release instructions,
and [release preparation](docs/release-preparation.md) for the customer rollout.

License: Apache-2.0.

## Development VM installation

For a VM that already has a production installation, provision the following
only in the local Node checkout's shell environment:

```sh
export DOOMER_DEV_INSTALL=1
export DOOMER_NATIVE_BINARY="$HOME/workspace/doomer/bin/doomer"
export DOOMER_API_URL=http://localhost:3000/api
export DOOMER_CONFIG_DIR="$HOME/.doomer-developer/doomer-testing"
unset DOOMER_TOKEN
```

Then `npm pack && npx . install` installs the local binary as
`~/.local/bin/doomer-dev`, keeps state in `~/.local/share/doomer-node-dev`, and
adds development-owned hooks. Production's `doomer` executable, installer state,
and hooks are preserved. Reinstalling either profile preserves the other's hook
positions so Codex trust keys do not alternate. Uninstalling development keeps
the shared skill used by production. Uninstalling production also preserves
the shared skill while a development installation remains.

Both profiles use fixed hook commands and start from the working directory
supplied by the agent. Codex registers additional checkouts when it recognizes
an edit target. To register one before an indirect edit, use the executable
and control key supplied by that request's hook.

```sh
doomer watch add /absolute/path/to/another-repo --control CONTROL_KEY
```

Run this before editing that repository and wait for success. Registration
establishes a baseline without uploading or starting a review. Repeating it
preserves pending changes. It affects only the selected running watcher; the
next request establishes its own watcher and scope. Upload permission is still
required. Production and development profiles remain separately installed, but
do not use them simultaneously on the same project unless you want both to
review its changes. New or changed hook definitions require native trust.

`doomer upgrade` delegates a Node-managed CLI to the npm package's `upgrade` command.
Unlike `update`, `upgrade` changes only the native executable: it does not install
skills, change agent selection, rewrite hooks, or grant upload permission. Use
`upgrade --check --json` to inspect the latest release without writing local state.
Development/local candidate binaries remain user-managed.


## Test an unpublished installer

Set `DOOMER_TEST_NATIVE` to a test-only Go build and `DOOMER_TEST_SKILLS` to the
skills checkout. Run `node --test test/setup.test.js`. The test packs this
checkout, invokes it through `npx`, and uses a temporary home for each run.
Set `DOOMER_TEST_LEGACY_PACKAGE` and `DOOMER_TEST_LEGACY_BINARY` to exercise
the old-to-new update with an actual older npm package and Go binary. The
browser approval case uses a loopback fixture and a disposable terminal. Set
`DOOMER_TEST_RELEASE_ARCHIVE=1` with a build stamped with the pinned CLI version
to verify checksum handling and the versioned install path.

## npm release channels

Stable three-part tags such as `0.1.0` publish to npm's `latest` channel.
Prerelease tags such as `0.1.0-beta.1` publish to `beta` without moving `latest`.
The Git tag must exactly match package.json and package-lock.json. GitHub Actions
publishes the exact package verified by Depot's package and real-agent checks.
Published versions are immutable; retries verify the existing bytes.

To test the beta installer with the matching Go CLI beta:

```sh
npx @doomerlabs/doomer@beta install
```

The npm installer version and Go CLI version are independent. See
`doomer.cliVersion` in `package.json` for the Go release tested in CI. Multi-profile
setup and Codex Quick behavior require a matching CLI. Test the packed manager
with the candidate binary before pinning the release. If an older CLI installs
only some profiles, Doctor lists the missing hook paths. Explicit local
development binaries continue to override the published default.

### Codex reviewer authorization

Codex setup separately proposes a reviewer policy for the verified Doomer account,
API, credential directory/profile, and saved repository scope. Upload approval and
native hook trust do not authorize this settings change. `install` and `onboard`
return `codexReviewPolicy` with the full proposal and its install/decline commands.
The full reviewer policy includes `watch add DIRECTORY --control KEY` for
one approved checkout during the active turn. Persistent registration stays
outside that grant. Use **View exact changes** during an update to review
the proposed scope before deciding.

Interactive setup asks before applying it. For noninteractive setup, review that
proposal, then rerun the following command using its exact digest:

```sh
npx @doomerlabs/doomer onboard --agent codex --reviewer-policy allow --reviewer-policy-proposal DIGEST
```

A digest applies to one reviewed proposal in one Codex home. Use `decline` to
save a refusal. Other proposals stay pending. Upload consent and existing
settings are preserved.

The Go installer checks the Codex CLI version it finds on `PATH`. For
supported Codex 0.169 through 0.177 releases, `auto_review.policy` replaces
the entire default policy. Doomer proposes adding its scoped approval to the
profile’s existing full policy, preserving custom rules. If there is no full
policy, Doomer can offer a local copy of the cached Codex default after
verifying its checksum. Accepting that copy stops automatic updates to the
default policy for that profile. Doomer respects saved declines.

If a managed policy overrides the profile or Doomer cannot verify a required
default, setup leaves the policy untouched, shows guidance for that profile,
and reports authorization as unverified. Use `/debug-config` in the affected
Codex session to check which policy is active.

`doctor --json` reports reviewer authorization as unverified and directs recovery
through `onboard` without making account-verification network calls. Configured
policy and a successful configuration reload still leave activation unverified: verify an
ordinary Doomer results/finding operation in the actual running Codex session.
A pending-policy proposal never grants permission to bypass an approval denial.

### Reviewer authorization during updates

`update` inspects the Codex reviewer policy for the selected service and account,
just like `onboard`. Missing or outdated policy requires a separate decision;
noninteractive output includes the proposal and its digest. After reviewing it,
use `update --reviewer-policy allow --reviewer-policy-proposal DIGEST` (or
`decline`). Existing declines are preserved.

Review upload consent includes source snapshots, task context, Quick
assessments, finding statuses, agreement flags, explanations, and supporting
evidence. With saved upload consent, Codex Quick sends task context and the
latest diff for triage before requesting the agent's assessment. A denial of
that assessment cannot undo earlier transfers. Full-tree preparation waits
for the assessment to be accepted. JSON diagnostics
report `reviewerAuthorization.uploadConsent`, `reviewerAuthorization.policy`, and
`reviewerAuthorization.activation` separately. Policy installation is not proof
that a running Codex session loaded it: reload or restart as instructed, then
verify a normal review and finding response. No setup command disables automatic
approval review or grants native hook trust.

### Claude review command permission

Onboarding separately offers narrow Claude Code allow rules for the installed
Doomer executable's `watch hypotheses`, `watch findings respond`, `watch findings ls`,
`watch results`, and `watch notice-ack` commands with `--control`. These permit
assessment and finding decisions with explanations through an active watcher;
they do not authorize installation, arbitrary shell commands, or override deny rules.
Review the displayed rules before accepting. For noninteractive onboarding, use
`--claude-review-permission allow` or `--claude-review-permission decline`. Saved
declines survive updates; only an explicit new decision changes them. Uninstall
removes only rules added by this installation. Existing user rules are preserved.
The opt-in also adds a scoped `autoMode.allow` explanation for these operations,
retaining `$defaults` and existing rules. Managed hard-deny rules still apply.

## Iterate from source on another machine

[Local iteration](docs/local-iteration.md) describes bundling all three local checkouts, leaving production, installing the bundled Node manager/CLI/skill, and logging in to a development service without publishing Doomer to npm.

`install` and `onboard` accept `--skill-source /absolute/path/to/skills` to install a local checkout containing `skills/doomer/SKILL.md` through the official skills CLI. This is an explicit per-run override; ordinary installs and updates retain the reviewed production skill pin.

### Codex account profiles and repair

When Codex is selected, `install`, `onboard`, `update`, and `install-hooks`
configure the invoking `CODEX_HOME` (default `~/.codex`) and initialized
Codex homes on the same machine. For a remote workspace, run setup on the
host that runs the agent. The local desktop's Hooks panel can show a
different profile from the remote agent.

- Discovery checks `~/.codex`, `~/.codex-*`, and `~/.codex_*`. A previous
  custom home stays in scope while it retains this manager's Codex hook.
- It also checks `Codex Accounts/profiles/*/home`,
  `Codex Accounts/original-runtime`, and `Doomer Developer/desktop/*/home`
  under `~/Library/Application Support`, `~/.config`, and absolute
  `XDG_CONFIG_HOME` or `APPDATA` paths.
- A settings file, hooks file, or sessions directory identifies an initialized
  profile. The default and account-managed homes can also be identified by
  `auth.json` without reading credentials. Empty directories and automatically
  discovered home symlinks are skipped. Named profiles inside one TOML file
  share the same home.
- Development installs keep to the invoking home and previously owned
  development profiles. Production skips secondary profiles owned exclusively
  by development. Setup preserves unrelated hooks, disabled settings and
  native trust. Each profile's reviewer authorization is a separate decision.

`npx @doomerlabs/doomer doctor --json` reports each discovered profile.
Add `--verify-account` to inspect its current reviewer policy without applying policy decisions. Policy
inspection may contact the configured service to verify account identity; a
failure is reported as unknown authorization, not as a missing policy.

`npx @doomerlabs/doomer doctor --fix` repairs hooks for already-configured
agents using the installed compatible CLI. It does not install missing software,
accept upload or reviewer permissions, enable disabled hooks, or modify trust.
Review changed hooks in the affected account profiles and restart those sessions;
configuration checks do not prove that a running session loaded the hooks.
