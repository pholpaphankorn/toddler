# Parent Controls

## Problem Statement

An agent in toddler's sandbox can reach any website and the internet, the servers on phol's Mac, and the macOS Keychain service. The sandbox blocks files outside the worktree, but nothing in toddler's config says which of these an agent may use. The sandbox runs unattended overnight, so an agent that is manipulated by the content it reads can send its own sign-in tokens to any site. Those tokens sit in the sandbox: Claude's sign-in is in the environment, and Codex's is in a file in its private home.

Sandcastle copies every key in `.sandcastle/.env` into the sandbox. Toddler blanks only 11 named keys, so a new key added to that file reaches the agent.

Nothing guards the rules themselves. A branch that an agent lands can edit the config, so one night's loosened rule would govern the next night's run.

## Solution

Toddler gets Parent Controls: rules that say what an agent may reach, read from a committed config that an agent cannot change. The rules are set in the `parentControl` key of `.sandcastle/config.json` and in one machine-wide file that applies to all projects. The stricter rule from either file wins. With no key, toddler behaves as it does today.

Three rules are set by phol:

- **Internet.** On or off. The model APIs are always reachable.
- **Sites.** A list to block while the internet is on, and a list to allow while it is off. Sites are matched by host name, with `*.` for subdomains.
- **Localhost and Keychain.** Whether an agent may reach servers on phol's Mac, and whether it may use the macOS Keychain service.

Site rules run through a CONNECT proxy that toddler runs on the host. The sandbox may connect only to the proxy's localhost port, and DNS is denied, so a tool that ignores the proxy setting fails closed. The localhost and Keychain rules are written into toddler's own Seatbelt profile, built on Sandcastle's public bind-mount provider. Sandcastle's profile is not changed upstream.

Sandcastle is upgraded from 0.14.0 to 0.19.0 first, because 0.19.0 adds the network and Mach-service options the profile needs. Every key in `.sandcastle/.env` is then blanked in the sandbox. Claude stages do not set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`: it forces Claude Code's default permission mode, which refuses every command in a `--print` stage, and Claude Code already keeps its own token out of the commands it runs.

The rules are read from the committed config on the base branch, not the agent's worktree. An issue that edits the rules lands only after phol merges it by hand. `doctor` shows the active rules.

## User Stories

1. As phol, I want to stop an agent from reaching the internet, so that a manipulated agent cannot send its sign-in anywhere.
2. As phol, I want to block chosen websites while the internet is on, so that I can keep a known bad site out without closing the internet.
3. As phol, I want to allow only chosen websites while the internet is off, so that an agent can fetch packages and nothing else.
4. As phol, I want to turn off servers on my Mac and the Keychain service for agents, so that an agent cannot reach what I keep local.
5. As phol, I want one machine-wide rules file as well as the project's, so that a rule I set for all my projects cannot be loosened by one project's config.
6. As phol, I want an agent's own branch unable to change the rules it runs under, so that a landed commit cannot loosen the next night's run.
7. As phol, I want an issue that edits the rules held for me to merge, so that a change to the rules gets my eyes before it applies.
8. As phol, I want no key from `.sandcastle/.env` to reach the sandbox, so that a new key I add there does not leak to an agent.
9. As phol, I want `doctor` to list the rules that are active, so that I can check what an agent may reach before a run.

## Implementation Decisions

- **Sandcastle upgrade.** Sandcastle moves from 0.14.0 to 0.19.0. Toddler's own `CLAUDE_CODE_TMPDIR` line is removed, because Sandcastle now sets it. Toddler keeps a worktree whose status check fails, as it already does for a kept worktree.
- **Environment keys.** Every key in `.sandcastle/.env` is blanked in the sandbox. A project that needs a token inside a sandbox sets it another way; this is a change of behaviour, and `doctor` names it when the file has keys.
- **The `parentControl` shape.** One key with four fields: `internet` (`"on"` or `"off"`), `blockSites` (a list of host names, used while the internet is on), `allowSites` (a list of host names, used while the internet is off), and `localhost` and `keychain` (booleans, both false by default when the key is present). A host name may start with `*.`. Hosts for the model APIs are always allowed: `api.anthropic.com` and `platform.claude.com` for Claude, and `chatgpt.com` and `auth.openai.com` for Codex.
- **Two rule files.** The project's rules are the `parentControl` key in `.sandcastle/config.json`. The machine-wide rules are in `parent-control.json` under toddler's per-user config folder, the same place toddler keeps its other machine settings. The stricter rule from either file wins: a host on either block list is blocked, `internet` is off if either says off, and `localhost` and `keychain` are off if either says so. When either file sets an allow list, only hosts on every allow list that is set are allowed.
- **Reading the rules.** Toddler reads both files from the committed state of the base branch, not from the agent's worktree or a branch. The sandbox can neither read nor write either file; the sandbox check in the research confirmed this for the project file.
- **The host proxy.** Toddler runs a CONNECT proxy on the host with the allow and block lists. The sandbox connects only to the proxy's localhost port, DNS is denied, and `HTTPS_PROXY` points at the proxy. A host on the block list, or off the allow list while the internet is off, gets a refusal. The proxy sees the host name, not the page path, and it does not decrypt traffic. Claude Code supports HTTP proxies, not SOCKS.
- **Node's fetch.** Node's `fetch` uses the proxy only with `NODE_USE_ENV_PROXY=1`. Toddler sets it for every stage, so a tool built on it does not fail closed without warning.
- **Keychain and localhost.** The localhost rule and the Keychain rule are written into toddler's own Seatbelt profile, built on Sandcastle's public bind-mount provider. When `keychain` is off, the sandbox is denied the `com.apple.SecurityServer` Mach service, and its environment names macOS's root certificate file in `SSL_CERT_FILE`, since some TLS clients (Codex) read root certificates through that service. When `localhost` is off, the sandbox may still connect to the proxy's own port, which the site rules need, and to no other localhost port. The profile is the only place that exception lives.
- **No Claude subprocess scrub.** Claude stages do not set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`. Under Seatbelt and in Docker it refused every command, and Claude Code keeps its own token out of commands without it (issue 246).
- **Landing guard.** A branch that edits the `parentControl` key in `.sandcastle/config.json` lands only after phol merges it by hand. It uses the hold landing setting from spec 16: the issue waits for phol. This check is part of landing, not a separate review.
- **Doctor.** `doctor` shows one row per active rule: internet, block and allow lists, localhost, Keychain, and the environment keys that are blanked. A row names the file that set it, the project or the machine-wide one.
- **Vocabulary.** A GLOSSARY entry for **Parent Controls** names the rules, the two files, and the difference from the sandbox: the sandbox is the boundary, and Parent Controls set what phol allows through it.

## Testing Decisions

- **Config reading.** Table tests over the project file, the machine-wide file, both, and neither, asserting that the stricter rule wins for each field. Prior art: the config tests.
- **Committed rules.** A real temporary git repository: a branch edits the rules, and the run still reads the base branch's rules. Prior art: the landing tests' repository fixture.
- **Landing guard.** A branch that edits the rules is held for phol, and a branch that does not edit them lands as usual. Prior art: the landing tests.
- **Proxy.** Real local proxy tests: an allowed host connects, a blocked host is refused, a host off the allow list is refused while the internet is off, and a direct connection with no proxy fails.
- **Profile.** A Seatbelt check on a disposable repository: with `keychain` off the SecurityServer service is refused, and with `localhost` off a connection to localhost is refused. The check runs only on macOS.
- **Environment keys.** A test that a key in `.sandcastle/.env` does not reach a sandbox stage's environment.
- **Doctor.** One test per rule row, reading the same resolved rules as the run.
- **Real stages.** A smoke run of a Claude stage and a Codex stage through the proxy, run only with phol's consent, since it uses the sign-ins and model calls.

## Out of Scope

- Asking sandcastle to add a localhost-port option upstream. Toddler builds its own profile instead.
- Sandcastle's `network: "none"` option, which cuts the model APIs.
- Per-issue or per-role rules.
- Inspecting page paths or decrypting traffic in the proxy.
- The Mach-service options 0.19.0 adds beyond the Keychain rule.
- Changing the sandbox boundary for files outside the worktree.

## Further Notes

- Spec 15 (readable layout, issues 200 to 229) comes first. Issue 240 lists 229 in `blocked_by`.
- Issues 240 to 249 are reserved for this spec.
- Choices recorded: the site rules go through toddler's own profile now, not a request to sandcastle; the rules sit in both the project file and a machine-wide file, the stricter winning; an issue that edits the rules is held for phol; every `.env` key is blanked.
- Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Sandbox**, **Parent Controls**).
- Prior decisions still hold: [spec 7](../7-harness-boundary/spec.md), which kept forge tokens out of sandboxes, and [spec 16](../16-landing-options/spec.md), whose hold setting the landing guard reuses.
