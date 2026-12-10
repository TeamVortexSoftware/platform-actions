# Promoting a repo to production

**SDLC workflow:** [Repo promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#repo-promotion).

Services operating in production have copies of their repositories in a
**separate GitHub organization**. Development deployment environments
(`develop`, `stg`, ...) source from actions running in the development
organization repository (eg. `<dev-gh-org>/<repo>`) where as production
deployment environments (`prod`, ...) source from the production organization
repository actions (eg. `<prod-gh-org>/<repo>`). _Shipping_ means promoting one
to the other.

Promotion is a manual button, not a branch push. A short stub in the production
copy calls one reusable workflow that holds all the logic.

## What it does

```
you dispatch  →  .github/workflows/vtx-promote-repo.yml   (the stub, in the PRODUCTION repo)
                        ↓  uses:
              platform-actions/.github/workflows/promote-repo.yml   (all the logic)
                        ↓
              settle WHICH commit: the `sha` you gave, or develop's tip read once
              run that commit's own gate script, if it has one
              log commit on top of it, recorded on develop
              FF main to the log commit on the DEVELOPMENT repo
              push main to the development org (origin)
              mirror LFS objects to the PRODUCTION org   (lfs: true only)
              push main to the PRODUCTION org (production remote)
```

The workflow only makes a single, no-op commit by the production service user.
It appends a line to `REPO_DEPLOYMENT_LOG.md`. **Pushing the target branch to
the production organization is what triggers that repo's deploy workflows** —
other than adding one empty commit, the promotion just moves refs. The empty
commit is to satisfy a Vercel dependency in that the service account user is a
member of the production Vercel team and so can trigger deployments on Vercel
projects.

Both hops are `--ff-only`. The two branches must never diverge, and a
fast-forward that cannot happen fails loudly rather than inventing a merge
commit.

## Which commit is promoted

**The one you name.** Dispatching takes an optional `sha`: the full id of a
commit on the source branch. The run promotes that commit and nothing after it.

**Left blank, the source branch's tip — read once.** The run resolves the tip at
its start and promotes exactly that commit, through the same path as a named
one. A pull request that merges while the run is going is not promoted with it.
Before this, the run shipped whatever the tip was at the moment it pushed, and a
change that merged in the seconds between an approval and the run went to
production unapproved.

Two rules hold for every promotion and cannot be switched off:

- the commit is a **landing on the source branch** — on its first-parent line,
  never a commit from inside a pull request;
- it **contains the target branch** — promoting something older than the last
  promotion would roll production back.

### The log commit, and the merge-back

The deployment-log commit is made **on top of the promoted commit**, so the tip
that reaches production is always the one authored by the service user.

How that commit gets onto the source branch depends on whether the branch has
moved on:

| The source branch's tip is | What is pushed to it |
| --- | --- |
| the promoted commit | the log commit — a plain fast-forward, as it always was |
| something newer (you named an older commit, or something landed mid-run) | a **merge-back** commit: parents are the tip and the log commit |

Against the tip, the merge-back changes the log file and nothing else — the run
checks, and refuses otherwise — so it is as pipeline-inert as the log commit. It
is what keeps the target branch an ancestor of the source branch, which the next
promotion's fast-forward needs. The source branch is never force-pushed: if it
moves during the push, the record is redone on the new tip, up to four times,
before any target branch moves.

One consequence. The landings between the promoted commit and the merge-back
cannot be promoted on their own afterwards, because the target branch is no
longer their ancestor. The next promotable commit is the merge-back or anything
after it.

A source branch whose rules forbid merge commits (required linear history) can
only ever promote its tip: naming an older commit fails at the push of the
merge-back, before any target branch has moved.

## A repo's own gate

What makes a commit fit for production is the repo's business: a full test run
that passed on exactly that commit, the services already live in development,
a release ticket. The shared workflow does not know and does not need to. It
asks the repo.

**The contract.** If the commit being promoted has a file at `gate-script`
(default `.github/scripts/promote-gate.sh`), the run checks out that commit
beside the clone and runs **that commit's own copy** with bash, from the root of
its tree, before anything is pushed:

| The gate gets | |
| --- | --- |
| `PROMOTE_SHA` | the commit being promoted — named, or the tip resolved at the start |
| `PROMOTE_SOURCE_REF`, `PROMOTE_TARGET_REF` | the two branches as refs in the clone, e.g. `origin/develop`, `origin/main`; full history is fetched |
| `PROMOTE_DEV_REPOSITORY` | `<owner>/<repo>` of the development repository |
| `GH_TOKEN` | the bot token, so `gh` can read the development repository from a job running in the production org |
| `PROMOTE_GATE_SECRET` | the optional `gate-secret`, for anything the bot token cannot read |
| `GITHUB_STEP_SUMMARY` | as in any step — write the reasons there |
| Node | the version in the commit's `.nvmrc`, when it has one |

**Exit 0 allows the promotion. Anything else refuses it**, and nothing is pushed.

The gate runs on the commit being promoted **whether it was named or resolved
from the tip**. The rules a commit is promoted under are the ones reviewed with
it, which is why the script is read from the commit and not from the tip.

- **A repo with no gate script is promoted as before.** Nothing to configure.
- **`gate-required: true`** refuses a commit that carries no gate script. Set it
  once the repo's gate has merged, or a commit from before the gate existed can
  be named to get around it.
- **The emergency switch** — `emergency-skip-gate` with an `emergency-reason` —
  is the only way past a gate. Without a reason the run refuses. The reason is
  written in the log row and the run summary. It skips the gate and nothing
  else: the two rules above still apply.

Run from the development org repo the action is **inert**. Only firing it in the
production repo triggers deployments.

## Installing it

Install it with the CLI, from the repo that is adopting it:

```bash
vortex repo gha install promote-repo   # writes .github/workflows/vtx-promote-repo.yml
```

Nothing to fill in — every value resolves from an organization-level Actions
variable or from the event.

`vortex repo gha update` keeps it current afterwards. Everything outside a
`# vtx:keep <name>` … `# vtx:end` block is refreshed from the published stub;
everything inside is yours. The `name` and the promotion itself — which repos it
crosses, which branches it moves between, the log path, whether LFS objects are
mirrored — sit inside blocks, so a repo on a different progression configures it
here rather than installing a different stub.

Dispatching takes the commit to promote (blank for the tip), an optional note
for the deployment log, defaulting to a timestamp, and the emergency switch with
its reason.

The dispatch form sits inside the `triggers` block, so it is yours and an update
never rewrites it. A copy installed before the `sha` and emergency fields
existed keeps working without them — it promotes the tip as it is when the run
starts. To get the fields, copy the three inputs from the published stub into
your block.

## Inputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml -->
| Input | Default | Description |
| --- | --- | --- |
| `dev-owner` | _required_ | Owner of the development repository — the source of truth. |
| `dev-repo` | _required_ | Name of the development repository. |
| `prod-owner` | _required_ | Owner of the production repository — the promotion destination. |
| `prod-repo` | _required_ | Name of the production repository. |
| `source-branch` | `develop` | Branch being promoted. |
| `target-branch` | `main` | Branch promoted onto, in BOTH repositories. Pushing it to the production repository is what triggers the production deploys. |
| `lfs` | `false` | Mirror Git LFS objects to the production repository, before the target branch is pushed there. Leave false unless the repo actually stores binaries through LFS. |
| `deployment-log-path` | `REPO_DEPLOYMENT_LOG.md` | Markdown log appended with one row per promotion, committed to the source branch before promoting. Set to an empty string to skip the commit. |
| `deployment-log-description` | `""` | Optional note for the log row and commit message. Blank becomes "production deployment at <time> UTC". |
| `sha` | `""` | The commit on the source branch to promote, as a full 40-character id. Blank promotes the source branch's tip as it is when the run starts — resolved once, so nothing that lands during the run is promoted with it. |
| `gate-script` | `.github/scripts/promote-gate.sh` | Path of the repo's own promotion gate, read from the commit being promoted and run with bash before anything is pushed. Exit 0 lets the promotion go on; anything else refuses it. A commit that has no file at this path is promoted without a gate, unless `gate-required` is true. |
| `gate-required` | `false` | Refuse a commit that carries no gate script. Set true once the repo has a gate, so a commit from before the gate existed cannot be promoted around it. |
| `emergency-skip-gate` | `false` | EMERGENCY ONLY. Promote without running the gate. Needs `emergency-reason`. The structure rules still apply. |
| `emergency-reason` | `""` | Why the gate is skipped. Required with `emergency-skip-gate`; written in the deployment log row and the run summary. |
| `commit-author` | `""` | Author of the deployment-log commit, as "Name <email>". Must be an identity the production deploy platform accepts — Vercel refuses a build whose commit author is not on its team. |
| `committer-name` | `platform-actions` | git user.name for the deployment-log commit. |
| `committer-email` | `platform-actions@users.noreply.github.com` | git user.email for the deployment-log commit. |
<!-- vtxmd:end -->

## Secrets

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=secrets -->
| Secret | Required | Description |
| --- | --- | --- |
| `bot-token` | yes | Bot PAT with write on both repositories' target branch and on the development repository's source branch. A GITHUB_TOKEN will not do — commits it authors do not trigger the production deploys. |
| `gate-secret` | no | Optional. Handed to the gate script as PROMOTE_GATE_SECRET and used for nothing else — for a gate that has to read something the bot token cannot. |
<!-- vtxmd:end -->

## Outputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=outputs -->
| Output | Description |
| --- | --- |
| `promoted-sha` | The commit now on the target branch in both repositories. |
| `content-sha` | The source-branch commit that was promoted: the one named in `sha`, or the tip resolved at the start. `promoted-sha` is the deployment commit on top of it (the same commit when the log is switched off). |
<!-- vtxmd:end -->

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/promote-repo.yml`
- The stub to install: `platform-actions/workflow-stubs/promote-repo.yml` —
  fetched from here by `vortex repo gha install`, so this is the only copy
