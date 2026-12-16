# Role loops

## Problem Statement

toddler has one loop today. It builds the issues people write and reviews what it builds. Nothing checks the project itself. Nobody runs the real app against a new case, nothing notices that a test has started failing on the base branch, and nothing turns what a person finds while using the app into an issue toddler can build. Each of those jobs needs a person to remember it.

Adding a second loop is harder than it looks. A loop that looks for problems would make its own requests to the forge, spend its own quota and file as many issues as it likes. Two loops in two terminals would also compete for the same slots and the same forge limit without knowing about each other.

## Solution

toddler runs its loops inside one run per project. `toddler` runs every enabled loop. `toddler run --loop <name>` runs only the loops named, for the times a person wants the implement-review loop alone to build features. All loops share one pool of slots, one quota and one budget of forge requests.

The first new loop is the testing loop. It runs independently of the implement-review loop. It tests the project, finds problems and writes each one as an issue labelled `toddler`, which the implement-review loop then builds. The testing role never implements anything itself. Each finding goes through the same gate: its shape is checked, its repro must fail twice on the base branch, it is checked against open and recently closed issues, and it counts against the role's new-issue cap. toddler's host writes the surviving findings to the tracker, because no forge token enters a sandbox.

Each finder role's new-issue cap and open-issue limit are set in config, and both default to 10 (see the caps below).

Every issue a role writes is labelled `toddler`, for toddler to build, or `adult`, for a person to act on. One rule decides which. A step only a person can do becomes an adult issue. A finding the repository already decides becomes a toddler issue. An undecided finding that reaches outside the repository or deletes important data becomes an adult decision issue, with a toddler follow-up blocked by it. Any other undecided finding is decided by toddler, which writes its choice in the issue.

## User Stories

1. As a person who runs toddler overnight, I want `toddler` to run the testing loop beside the implement-review loop, so that problems in the project are found without my asking.
2. As a person who wants features built, I want `toddler run --loop implement-review` to run only that loop, so that I can build features without the testing loop running too.
3. As a person reading the queue in the morning, I want each testing finding to be an issue with steps to reproduce, expected and actual behaviour and acceptance criteria, so that I can see what was found and why.
4. As a person who wants a limit on new issues, I want each role's limit to be a setting with its own count and window, so that a noisy role cannot flood the queue and I choose how fast it may file.
5. As a person whose queue is already full of open issues from a role, I want that role to stop filing until those issues close, so that its findings do not pile up faster than they are built.
6. As a person who has already seen a problem, I want a finding that matches an open issue to be skipped, and one that matches a recently closed issue to be filed as a regression that links the old one, so that the same problem is not reported twice.
7. As a person who closed an issue as won't fix, I want the same finding to stay suppressed, so that a closed decision is not reopened by the next session.
8. As a person whose project is public, I want findings written only through toddler's host, so that no forge token reaches an agent session.
9. As a person who gets a finding that does not reproduce, I want it dropped before it reaches the queue, so that a flaky test does not become an issue.
10. As a person who reads the forge's request history, I want all loops to stay inside one shared request budget, so that running more loops never exceeds the limit the implement-review loop already keeps.
11. As a person who sets the testing loop's live-run command, I want toddler to run it on landed, reviewed code outside the sandbox and show its output to the testing session, so that the testing role checks the real app, not only the unit tests.
12. As a person who has just landed a spec, I want the testing loop to look at that spec's behaviour next, so that its new features are tested first.
13. As a person whose base branch is red, I want the testing loop to file one issue about the red base and stop, so that it does not write findings on top of a broken build.

## Implementation Decisions

- **One run, many loops.** A loop is a named kind of work with its own cadence and its own due check. A loop takes its slots, quota and forge budget from the run that holds it. The implement-review loop is the loop that exists today, and it keeps its behaviour. The testing loop is the first new one.
- **Selection.** `toddler` with no flag runs every loop the config enables. `toddler run --loop <name>` runs only the named loops, and the flag can repeat. An unknown loop name is an error that lists the valid names. The shape of the flag is one of the open choices below.
- **Finder stage.** A finder stage is a read-only session of up to 90 minutes. It gets a fresh worktree on the landed base branch, not an issue branch. It commits nothing. It ends with one findings block, the same way review ends with its verdict block. A finder stage takes a slot only when no toddler issue is ready to start and nothing is waiting to land. At most one finder stage runs at a time. A finder stage runs only on spare quota, and it uses the review role's models.
- **Findings.** A finding has a title, a kind, a severity, a fingerprint made of the role, the rule or charter, the file and the symbol, steps to reproduce from a clean checkout, the expected behaviour quoting the exact line that states it, with its path, from the README, GLOSSARY, AGENTS.md, CLAUDE.md, a spec, an issue or a closed adult issue's Decision section, the actual behaviour, the environment (commit, Node, git and macOS versions), up to 40 lines of evidence and acceptance criteria. A finding also carries whether a step only a person can do is needed, whether the agent marks it adult, its askBefore class if it has one, and, when no quoted line decides it, the decision it needs: a question, two or more options and a recommendation. A finding that fails the shape check is dropped and counted in the run's state.
- **Host gate.** Each finding passes five steps in order: the shape check; a replay, where a finding with a repro command must fail twice on the base branch in a sandbox with no agent, or it is dropped as flaky; the dedupe; the labelling rule; and the caps. Only a finding that passes all five is written.
- **Labelling.** After the dedupe and before the caps, the host gives each finding one label, `toddler` or `adult`, by these steps in order:
  1. A finding the agent marks adult, or whose steps need a person (a device, a sign-in, consent, money, or a forge setting only a person can switch on), is an `adult` hands-on issue.
  2. A finding whose quoted line the host finds on the base commit is a `toddler` issue. A quote the host cannot find on the base commit does not decide the finding.
  3. An undecided finding in an askBefore class, or whose file matches `askPaths`, is an `adult` decision issue. It carries its question, options and recommendation and is written with a `toddler` follow-up blocked by it. The follow-up builds the option the person records under Decision.
  4. Any other undecided finding is a `toddler` issue. toddler decides it and records its choice in a "Decision toddler made" section, and the run summary lists each one.
  
  The askBefore classes are changes that reach outside the repository, such as publishing or calls to external services, and changes that delete important data, including saved run state, logs and timing history. The agent declares a finding's class; `askPaths` is a config list of path patterns, empty by default, that the host matches against the finding's file. The agent may mark a finding adult. The host never turns an adult finding into a toddler issue.
- **Dedupe.** The fingerprint key holds no line numbers, so an edit that moves code does not make a new finding. A finding whose key matches an open issue is skipped. A finding whose key matches an issue closed in the last 90 days is filed as a regression that links the old issue. Issues closed as won't fix keep their key suppressed. The finder agent also sees its role's open titles in its prompt, and a near match is recorded in the run's state and not filed.
- **New-issue cap.** Config sets `issueCap` with a `count` (default 10) and a `per` window: `day` (the default, a local calendar day), `hour` (a rolling hour) or `run` (one toddler run from start to stop). Each role keeps its own count. A finding over the cap stays in the run's state and is offered again when the window opens.
- **Open-issue limit.** Config sets `openIssueLimit` (default 10). A role files nothing new while that many of its own issues are open. Findings over this limit wait in the same way. This limit is one of the open choices below. It bounds the queue whatever window the cap uses.
- **Adult cap.** Config sets `adultIssueCap` with a `count` of 2 and a `per` of `day`, and `adultOpenLimit` of 3. Each role keeps its own count. Adult issues use these limits, not the toddler cap or the open-issue limit. A decision issue and its follow-up are held together, since the follow-up is not written before the decision it waits for. The follow-up counts against the toddler cap.
- **Tracker writes.** The tracker gains a write for a new issue, and a read of closed issues for the dedupe. On the files tracker, a finding becomes an issue file in one findings spec per role, labelled `toddler` or `adult` by the labelling rule. The host numbers it under a lock, one above the highest issue number in use, and lands it through the landing setting (spec 16), the same as code: a request when the setting opens one, or a direct push to the base branch when it is `push`. On GitHub and GitLab, the host creates the issue on the forge, labelled `toddler` or `adult` and `found-by-<role>`, with a hidden marker that holds its fingerprint. No file in the repository is edited for a forge issue. The labels are created by setup, as spec 14 already requires.
- **Queue order.** Findings queue behind the person's own issues until the planning role exists. This is the default below, and it is one of the open choices.
- **Shared request budget.** Every forge read and write from any loop goes through the forge's existing fetch lock and cooldown. A finder session holds no forge token, so it can only reach the forge through the host. Requests the sandbox makes to other hosts, such as the package registry, are not counted in this budget. Blocking them is the sandbox controls work, not this spec.
- **Testing role skills.** The role uses the skills the implement role already bundles for diagnosing bugs and test-driven work, plus two new skills toddler writes itself: exploratory testing, which holds the charter template and the session debrief, and bug report, which holds the field list that every finding follows. The config check only accepts a role's skills when they are listed beside the vendored ones, so the new skills are listed there too.
- **Testing role models.** The testing role uses the review role's models and efforts. Its config entry takes the same settings as the other roles.
- **Testing role order of work.** Each session starts by running the test suite on the base branch. If the base is red, the role files one issue about the red base and stops. Otherwise it picks a charter in this order: a spec whose last issue landed since the last session; failing or flaky tests on the base; the least-covered module; a risk from the heuristic test strategy model's product factors (structure, function, data, interfaces, platform, operations and time); and a docs walkthrough. The role writes no code, creates no branch and commits nothing.
- **Live run.** The config takes a `liveTest` command, which for toddler is the existing overnight smoke script. The host runs it outside the sandbox, because it creates sandboxes of its own, and only on landed, reviewed code. Its output tail goes to the testing session. For toddler, it uses fake agents and no model quota.
- **Bug acceptance.** Every finding's first acceptance criterion reads: a test reproduces this and fails on the base branch, then passes. This fits the test-driven skill the implement role already uses.
- **Cadence.** The testing loop runs a session when a spec's last issue lands, and one baseline session each night. At most one testing session runs at a time.

## Testing Decisions

Tests check external behaviour only: what the run files, what the tracker holds, what a fake agent receives and what the output says.

- **Loop selection.** Test that `toddler` with no flag runs every enabled loop, that a named loop runs alone and that an unknown name is refused with the valid names listed.
- **Shared slots.** Test with a fixed fake run that a finder stage never takes a slot while an issue is ready to start, and that a second finder stage waits while one runs.
- **Shape and replay.** Test that a malformed block is dropped and counted, that a repro failing on both replays is kept, and that a repro passing on either replay is dropped as flaky.
- **Labelling.** Test that a finding whose quoted line is on the base commit is labelled toddler, that a quote absent from the base does not decide it, that an agent-marked adult finding is never relabelled toddler, that an undecided finding in an askBefore class writes an adult decision issue with a blocked follow-up, and that any other undecided finding is written as toddler with a "Decision toddler made" section. Test that the adult cap holds the third adult issue in one local day and an adult issue beyond the fourth open one.
- **Dedupe.** Test that a key matching an open issue is skipped, that a key matching an issue closed within 90 days is filed as a regression linking it, that an older closed issue is filed as new, that a won't-fix key stays suppressed and that a line-number change alone makes no new finding.
- **Caps.** Test that with the default window the eleventh finding in a local day is held and offered the next day, that changing `per` or `count` in config changes when findings are held, and that no new finding is filed while the role's open issues reach `openIssueLimit`.
- **Tracker writes.** Test on a fixture repository that the files tracker writes issue files with the next number, and test with a fake GitHub and a fake GitLab response that the issue carries `toddler`, `found-by-<role>` and the fingerprint marker. Read the written issue back.
- **Request budget.** Test with a counting fake forge that the finder and implementation loops together never exceed the limit that one loop alone keeps.
- **Live run.** Test with a fake live-run command that its output tail reaches the testing session, and that a failing command files one finding rather than stopping the run.
- **Red base.** Test that a red base produces one issue and no other finding.
- **Real app.** Once, by hand on a Mac, run the real app against a scratch repository with a test seeded to fail. Record the run and its issue in the evidence folder.
- Prior art: `tests/scheduler.test.ts` for slots and admission, `tests/tracker.test.ts` and `tests/tracker-base.test.ts` for tracker reads, `tests/forge.test.ts` for the forge fetch lock and cooldown, `tests/runner-fixture.ts` for the fake agent, and `scripts/smoke-overnight.ts` for the live run.

## Out of Scope

- The planning role, which reorders the queue and reads these findings. Its spec rewrites the planning role.
- The refactoring role and the security role, each with its own spec. The security role's private findings folder is decided there.
- Running several projects from one parent folder and sharing the request budget across them. That is the multi-project spec.
- Blocking the sandbox's open network. The sandbox controls work decides that.
- Token and context limits inside a long testing session.
- Browser-driven tests inside the sandbox. The sandbox does not yet run a browser.

## Further Notes

- The first issue, 260, is blocked by issue 229, the last issue of the readable layout spec (15). The rest of this spec waits on it through that chain.
- The issues in this spec are numbered 260 to 277.
- Three choices are open. Each has a recommended answer, which the issues above already assume: keep the open-issue limit; run loops with a `--loop` flag; and queue findings behind the person's own issues. If the answer differs, the issues named here change with it.
- The new-issue cap's window is set in config. The default `day` gives at most 10 findings per role per local day, and the open-issue limit bounds the queue whatever window is chosen.
- Findings are committed files on the public repository. A finding about an unpatched vulnerability never becomes an issue file. The security role's spec decides where those go.
