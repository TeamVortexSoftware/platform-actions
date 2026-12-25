# Promoting a repo

**SDLC workflows:** [Staging promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#staging-promotion)
and [Repo promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#repo-promotion).

A deployment environment runs what is on its branch. Promotion moves a commit
from one environment's branch to the next, one hop per run. Services operating
in production have a copy of their repository in a **separate GitHub
organization**, so the hop to production crosses organizations and the hop to
staging doesn't.

Promotion is a manual button, not a branch push. Two short stubs call one
reusable workflow that holds all the logic:

| Stub | Runs in | Moves |
| --- | --- | --- |
| `promote-to-staging` | the development org | development's `develop` → development's `main` |
| `promote-repo` | the production org | development's source branch → production's `main` |

Each is inert in the other organization.

## What it does

```
you dispatch  →  .github/workflows/vtx-promote-to-staging.yml  or  vtx-promote-repo.yml
                        ↓  uses:
              platform-actions/.github/workflows/promote-repo.yml   (all the logic)
                        ↓
              pick the commit, once
              stg: check its required workflows and approvals
              check it is on the source branch, and the target can fast-forward to it
              mirror LFS objects to the PRODUCTION org   (prod, lfs: true only)
              push the target branch in the environment's repo
```

**Which commit.** It must be on the source branch, and the target branch must be
able to fast-forward to it. It doesn't have to be the newest. Blank means the
source branch's tip as it is when the run starts. A branch only ever moves
forward, so a rollback is a revert, merged and promoted the same way. A commit
whose message carries a CI-skip directive is refused, because GitHub would skip
every deploy on the push.

The workflow commits nothing and never writes the source branch. **Pushing the
target branch is what triggers the environment's deploy workflows**, so what
deploys is exactly the commit that was tested.

### To staging

The stub has one optional field, **Ticket or commit**:

- **A ticket:** the commit on its Deploys line. No Deploys line, or one that
  names another repo, stops the promotion.
- **A commit:** that commit, in full or shortened.
- **Blank:** `develop`'s tip.

Before anything moves, the run checks what the repo's entry in `infra-data-dev`
requires: `staging_deployment_required_workflows` must have passed for that exact
commit, and `staging_deployment_required_approvals` people (0 when not set) must
have approved it for `stg` on the ticket. A repo that requires approvals can only
be promoted with a ticket. The check is
[check-ticket-approval](../actions/check-ticket-approval.md).

### To production

The stub takes one optional field, `sha`.

- **A repo with staging** sets `source-branch: main`, the branch staging runs.
  Only production's `main` moves.
- **A repo without staging** leaves `source-branch: develop`. Development's
  `main` runs nothing there, and moves to the same commit in the same run, so the
  two copies of `main` stay the same.

Don't leave `source-branch: develop` in a repo that has staging: the production
run would move staging's branch too, without its checks.

## Installing it

Install with the CLI, from the repo that is adopting it:

```bash
vortex repo gha install promote-to-staging   # writes .github/workflows/vtx-promote-to-staging.yml
vortex repo gha install promote-repo         # writes .github/workflows/vtx-promote-repo.yml
```

Every value resolves from an organization-level Actions variable or from the
event. The one to edit is `source-branch` in `promote-repo`, for a repo with
staging.

The staging stub also needs, in the development org:

- the secrets `VTX_INFRA_DEV_BOT_PAT` and `LINEAR_APPROVAL_CHECK_API_KEY`
  readable by the repo (each lists its repos in
  `infra-data-dev/data/core-infra/repos.yml`), and
- a bypass for the bot on the target branch's ruleset, because it pushes the
  branch rather than opening a PR.

`vortex repo gha update` keeps both current afterwards. Everything outside a
`# vtx:keep <name>` … `# vtx:end` block is refreshed from the published stub;
everything inside is yours.

## Inputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml -->
| Input | Default | Description |
| --- | --- | --- |
| `environment` | `prod` | The deployment environment to promote to: `stg`, in the development repository, or `prod`, in the production repository. |
| `dev-owner` | _required_ | Owner of the development repository — the source of truth. |
| `dev-repo` | _required_ | Name of the development repository. |
| `prod-owner` | `""` | Owner of the production repository. Required for `prod`; unused for `stg`. |
| `prod-repo` | `""` | Name of the production repository. Required for `prod`; unused for `stg`. |
| `source-branch` | `develop` | Branch of the development repository the commit is promoted from. To `prod`, a repo with a staging environment sets the branch staging runs. |
| `target-branch` | `main` | Branch tied to the environment. Pushing it is what triggers the deploys. To `prod`, when it differs from the source branch, the development repository's branch of the same name moves with it. |
| `sha` | `""` | The commit to promote. It must be on the source branch, and the target branch must be able to fast-forward to it. Blank, with no ticket, means the source branch's tip as it is when the run starts. |
| `ticket` | `""` | For `stg`, in place of `sha`: the ticket whose Deploys line names the commit. Required when the repo requires approvals for staging. |
| `infra-data-prod-org` | `""` | For `stg`: the GitHub organization of infra-data-prod, which holds the approver lists. |
| `lfs` | `false` | For `prod`: mirror Git LFS objects to the production repository, before the target branch is pushed there. Leave false unless the repo actually stores binaries through LFS. |
| `deployment-log-path` | `""` | Unused. Kept so a stub from before OPS-2007 can still call this workflow. |
| `deployment-log-description` | `""` | Unused. Kept so a stub from before OPS-2007 can still call this workflow. |
| `commit-author` | `""` | Unused. Kept so a stub from before OPS-2007 can still call this workflow. |
| `committer-name` | `""` | Unused. Kept so a stub from before OPS-2007 can still call this workflow. |
| `committer-email` | `""` | Unused. Kept so a stub from before OPS-2007 can still call this workflow. |
<!-- vtxmd:end -->

## Secrets

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=secrets -->
| Secret | Required | Description |
| --- | --- | --- |
| `bot-token` | yes | Bot PAT with write on the branches the promotion moves. To `prod`, that is both repositories; to `stg`, the development repository, plus read on the infra-data repositories and on the repo's Actions runs. A GITHUB_TOKEN will not do — a push it makes does not trigger the deploys. |
| `linear-api-key` | no | For `stg`: Linear key of the approval check, to read a ticket. |
| `npm-token` | no | For `stg`: read token for the organization's npm packages, to install the vortex CLI. |
<!-- vtxmd:end -->

## Outputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=outputs -->
| Output | Description |
| --- | --- |
| `promoted-sha` | The commit now on the target branch. |
<!-- vtxmd:end -->

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/promote-repo.yml`
- The stubs to install: `platform-actions/workflow-stubs/promote-to-staging.yml`
  and `promote-repo.yml` — fetched from here by `vortex repo gha install`, so
  these are the only copies
