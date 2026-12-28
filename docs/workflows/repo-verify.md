# repo-verify: PR verification

**SDLC workflow:** none. It verifies pull requests and deploys nothing.

Every repo on the platform verifies its pull requests the same way: a short stub
in the repo calls one reusable workflow that holds all the logic.

This page covers `repo-verify` specifically. What it has in common with every
other workflow stub — the stub/reusable split, keep blocks, installing and
staying current — is in
[workflow stubs](README.md).

### Contents

<!-- vtxmd:toc from-level=2 to-level=2 -->
* [What you get](#what-you-get)
* [The stub](#the-stub)
* [The triggers, and the draft gate](#the-triggers-and-the-draft-gate)
* [What each target has to satisfy](#what-each-target-has-to-satisfy)
* [When a target needs the CLI itself](#when-a-target-needs-the-cli-itself)
* [When a target needs terraform](#when-a-target-needs-terraform)
* [No AWS session](#no-aws-session)
* [Its inputs and secrets](#its-inputs-and-secrets)
* [Adopting it in a repo](#adopting-it-in-a-repo)
* [Where things live](#where-things-live)
<!-- vtxmd:end -->

## What you get

```
repo's PR  →  .github/workflows/vtx-repo-verify.yml   (the stub, in your repo)
                        ↓  uses:
              platform-actions/.github/workflows/repo-verify.yml   (all the logic)
                        ↓  runs, as four concurrent jobs
              lint        test        validate        generate
```

Each job is its own runner. It checks the repo out (submodules included,
recursively), installs Node and pnpm from the repo's own `.nvmrc` and
`packageManager`, runs `pnpm install --frozen-lockfile`, runs its one
`vortex:<concern>:all` target, and then requires the working tree to be
unchanged. That preamble is the `setup-vortex-repo` composite action; the tree
check is `assert-clean-tree`.

**Separate jobs rather than steps of one, so one run tells you everything.** Run
sequentially, a lint failure ends the run and you never learn whether the tests
pass — you fix lint, push, and meet the next failure a run later. Separate jobs
also mean separate check names, which is what a branch-protection rule keys off.

## The stub

The file `vortex repo gha install repo-verify` writes into your repo is
[`workflow-stubs/repo-verify.yml`](../../workflow-stubs/repo-verify.yml) — read it
there rather than a copy here, which would be a second version to keep in step.

It is worth opening once. Every setting is written out at its default value with
a description block above it giving each one's name, default and effect, and that
block is refreshed on every `vortex repo gha update`, so it is the reference this
page deliberately does not duplicate.

## The triggers, and the draft gate

**The triggers are not yours to change.** They and the `if:` on the `verify` job
are the two halves of the draft gate, and both sit outside every `vtx:keep`
block. Leave one half repo-editable and a repo could end up holding just one — an
`if:` that skips drafts with no `ready_for_review` to fire when the draft is
marked ready, so the pull request never verifies at all.

| Type               | Why it is in the list                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `opened`           | a pull request appears. Skipped while it is a draft.                                                        |
| `synchronize`      | a commit is pushed. **The one people delete as redundant** — without it, a PR that fails, gets fixed and is re-pushed never re-verifies, leaving a green tick on a tree that no longer exists. |
| `reopened`         | a closed pull request comes back.                                                                           |
| `ready_for_review` | a draft is marked ready. The run that matters: the first full verification of the finished tree.             |

That trap in the `synchronize` row is live elsewhere on the platform; see
[platform-gotchas.md](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/platform-gotchas.md).

**The draft gate: a draft pull request does not verify.** Review is iterative,
and without the gate every push during a review fires the whole fan-out.
With it, iteration is free and the runners are spent once — on the tree the
review finished with. Marking the PR ready fires `ready_for_review` and the run
happens then; a push to an already-ready PR still re-verifies through
`synchronize`. The gate buys cheap iteration, never a way to merge something
unverified.

**What the gate is for, on the other side.** The platform's ticket workflow is
built on it: `vortex repo branches pr` opens drafts, fixes are pushed onto them
during review for nothing, and `vortex repo branches ready` ends the pass and
fires this run across every repo the ticket touched. That loop, and who runs
which half of it, is in
[working-with-claude.md](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/working-with-claude.md).

A gated push still _creates_ a run: it completes as `skipped` in about two
seconds, having claimed no runner. While a PR is a draft the only check on it is
`verify` (skipped) — the inner job checks do not exist at all. **A
branch-protection rule must therefore require the inner job names, never
`verify`**: a rule keyed on `verify` would be satisfied by a skipped one.

**Which jobs a merge requires.** `lint`, `test` and `generate` judge only the
pull request's own content, so they are the ones a rule should require:
`verify / lint`, `verify / test`, `verify / generate`. **`verify / validate` is
deliberately not required.** It checks data against contracts published
elsewhere — the JSON schemas config-utility publishes — so it can fail because a
schema change has not been published yet, through no fault of the pull request.
Its failure still shows on the PR.

Which repositories require them is a setting on GitHub, not in this workflow: each
repository's default-branch ruleset, managed by terraform alongside the rest of
its GitHub settings. A required check also refuses a direct push to that branch,
so anything that pushes directly needs a bypass on the same ruleset.

Take the names from the workflow rather than from a list written down elsewhere.
A rule naming a job that no longer reports blocks every merge, for good, and the
set has changed before — `build` was one of these names until it was removed.

The `github.event_name` half of the condition keeps `workflow_dispatch` working,
where there is no `pull_request` payload to read `draft` from.

**`workflow_dispatch` runs verification on demand**, against a branch you pick —
useful for re-checking a branch after a change to the shared workflow lands, or
for checking one that has no PR open yet. GitHub only surfaces the "Run workflow"
button once the file is on the repo's default branch, so it will not appear on
the PR that first installs the stub.

## What each target has to satisfy

The targets themselves are defined in
[script-targets.md](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/script-targets.md).
What this workflow additionally requires of them:

| Target                | Requirement                                                       |
| --------------------- | ----------------------------------------------------------------- |
| `vortex:lint:all`     | Read-only. Must not modify the tree.                              |
| `vortex:test:all`     | Read-only, and **must run without credentials** (see below).      |
| `vortex:validate:all` | Read-only. Must not modify the tree.                              |
| `vortex:generate:all` | Mutates by design; the tree must be clean afterwards.             |

`vortex:build:all` is not in that list. It is a platform target still, called by
[repo-release](repo-release.md) per matrix entry — it is simply not a
verification concern. A job belongs here only if something consumes what it
produces and turns it into a verdict about the repo. Building and discarding
produced no verdict beyond "the command exited 0", and that one is already
lint's.

**A dirty tree fails the job — every job.** After its target, each job stages
everything and fails if anything changed. Staging first is deliberate: a _new_
file counts as drift, not only a modified one, and `git diff` alone would ignore
an untracked path — which is exactly how a newly generated file would slip
through.

One check, four reasons it fires:

| Job        | A dirty tree means                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `lint`     | the target modified something. `lint` is a read-only concern — mutating fixes belong in `vortex:lint:fix`. |
| `test`     | the test battery wrote into the repo. Write to a temp dir, or gitignore the output.                        |
| `validate` | the target modified something. `validate` is a read-only concern — it checks data and changes nothing.     |
| `generate` | a source was edited without regenerating. Run the target locally and commit the result.                    |

The read-only concerns were always required not to modify the tree; this is the
first time it is enforced rather than documented. **Expect adoption to find
something.** A job that fails here is reporting a real defect in the repo, not a
strict check working. Fix the target or ignore the output; don't weaken the
check.

## When a target needs the CLI itself

Some `vortex:<concern>:all` targets shell out to a bare `vortex` —
`vortex:generate:all` does in the infra repos. **Nothing to configure:**
`setup-vortex-repo` asks whether the repo supplies the CLI, and installs it when
it does not.

The question it asks is whether `node_modules/.bin/vortex` exists, which is where
`pnpm install` links a dependency's binary and where a `vortex:*` target finds
it, since pnpm puts that directory on PATH when it runs a script. Present,
nothing happens. Absent, the CLI is fetched globally.

There used to be an `install-vortex-cli` input for this, and forgetting to set it
produced a failure with nothing to point at. Whether a repo carries
`config-utility` as a dependency stays that repo's decision — the workflow just
adapts to the answer.

One caveat: the install is skipped when no `npm-token` is available, because it
could not succeed. A target that then needs `vortex` fails on its own and says
so.

It installs the **newest** version, unless `cli-version` names one. A runner starts
clean every time, so the newest is the simplest thing to install, and the CLI's
own staleness gate never has cause to fire in CI. A repo in the production
organization names one, so a new CLI release reaches it only when that repo is
changed ([pinned stubs](README.md#pinned-stubs)).

It checks before installing, so a job that already has the CLI pays nothing. It
needs the `npm-token` secret, and fails with a clear message rather than a later
`command not found` if the token is missing or the install lands off PATH.

## When a target needs terraform

Terraform is supplied the same way the CLI is: automatically, from something the
repo already states. GitHub's runner images stopped shipping it, so a repo whose
target shells out to it — the infra repos' `vortex:lint:all` runs `vortex tfm
lint`, which runs `terraform fmt` — declares its minimum in `vortex.yml`:

```yaml
behavior:
  terraform:
    minimum_version: "1.14.3"
```

`setup-vortex-repo` asks the CLI (`vortex tfm terraform-version`) and installs
exactly that release on every job's runner. A repo that declares nothing gets
nothing, and there is no workflow setting for it — the version is written in one
place, and a service repo never sees it.

## No AWS session

**Nothing in this workflow gets AWS credentials.** A shared workflow that every
repo calls is the wrong place to hold a role.

If a repo's test suite needs the vault, that is for the repo to solve: scope
`vortex:test:all` to the credential-free suites, and run the vault-backed ones in
a job of the repo's own, added to the stub's `vtx:keep extra` block, that logs in
with one of the repo's `ACTIONS_AWS_<ROLE NAME>_ROLE__<ACCOUNT>` roles. The
credentials stay on that one job. `config-utility` is the live example: its `vortex:test:all` is
`test:all:no-vault`, and its stub adds a `vault-test` job for the rest.

## Its inputs and secrets

All optional, and the stub is where they are documented — see
[Inputs and secrets](README.md#inputs-and-secrets) for why a
table here would rot.

There is one setting per job, named for the target it runs:

|                                                            |                                |
| ---------------------------------------------------------- | ------------------------------ |
| `skip-lint`, `skip-test`, `skip-validate`, `skip-generate` | default `false` — the job runs |

Plus `node-version` (empty means read `.nvmrc`) and `submodules` (`recursive`).
Read the stub for what each does.

| Secret      | Required when                                                                                                                                                                                                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssh-key`   | The repo has submodules. `.gitmodules` uses SSH URLs here, which the default workflow token cannot satisfy — without a key, checkout silently produces an empty submodule directory.                                                                                                                                                                 |
| `npm-token` | The repo installs a package from the `@teamvortexsoftware` scope. Pass `secrets.NPM_READ_TOKEN` — the read credential is an **org-level** Actions secret under that name, so every repo has it. `NPM_TOKEN` is a repo-level secret on the two `infra-data` repos only. Written to the runner's user-level `~/.npmrc`, never the repo's committed one. |

**It is `NPM_READ_TOKEN`, not `NPM_TOKEN`.** Getting this wrong is quiet rather
than loud: the token resolves to an empty string, npm answers an unauthenticated
private-package request with **404 rather than 401**, and the run fails with
`ERR_PNPM_FETCH_404` on a package that plainly exists.

The stub already passes both secrets and every setting, so changing one means
editing the value that is already there, between the `vtx:keep inputs` markers —
never adding a `with:` block of your own.

## Adopting it in a repo

1. **Install the profile** if the repo doesn't have one — `vortex repo profile apply`
   gives it `package.json`, `.nvmrc`, `.npmrc` and the `vortex:*`
   placeholders. See [script-targets.md](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/script-targets.md).
2. **Plumb the targets you actually have.** A placeholder is a free pass, so
   plumbing is what makes verification mean anything. Start with
   `vortex:generate:all` — it is the one that catches real drift.
3. **Install the stub** — `vortex repo gha install repo-verify`. It says so if a
   target the workflow runs is missing from `package.json`, and points at
   `vortex repo profile apply`. Advisory: the install still succeeds.
4. **Add secrets** if the repo needs them, per the table.
5. **Open a PR and watch the checks run.** If one fails on first adoption,
   that is the workflow doing its job — something in the repo was already stale,
   or a target you believed was read-only isn't.

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/repo-verify.yml`
- The stub to install: `platform-actions/workflow-stubs/repo-verify.yml` —
  fetched from here by `vortex repo gha install`, so this is the only copy
- The composite actions it builds on:
  `platform-actions/actions/setup-vortex-repo/` and
  `platform-actions/actions/assert-clean-tree/`
- The target definitions:
  [script-targets.md](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/script-targets.md)
- The family contract: [workflow stubs](README.md)
