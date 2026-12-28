# Promoting a repo

**SDLC workflows:** [Development promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#development-promotion)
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
              check its required workflows and approvals
              check that only authorized workflows would run in production   (prod only)
              check it is on the source branch, and the target can fast-forward to it
              mirror LFS objects to the PRODUCTION org   (prod, lfs: true only)
              push the target branch in the environment's repo
```

**Which commit.** It must be on the source branch, and the target branch must be
able to fast-forward to it. A branch only ever moves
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

The stub takes a **Ticket**. The commit is the one its Deploys line names. Before
anything moves, [check-ticket-approval](../actions/check-ticket-approval.md)
checks that enough people approved that commit for `prod`, none of them whoever
started the run, and that the repo's required workflows passed for it. No ticket,
no promotion.

**Only authorized workflows run in production.** Every workflow file of the repo
goes to production with the commit. The run reads the ones in that commit
([`vortex repo gha lint`](https://github.com/TeamVortexSoftware/config-utility/blob/main/docs/cli-usage/repo.md#vortex-repo-gha-lint))
and stops if a job would run there in a workflow that isn't on the repo's
`production_authorized_workflows` in `infra-data-prod`. To let it through, switch
each job off in production, or have the workflow authorized:

```yaml
if: ${{ vars.VTX_INFRA_ENV != 'production' }}
```

A repo with no such list yet isn't stopped: the run only lists the jobs.

**In an emergency**, leave the ticket blank and give an **emergency reason** that
starts with `EMERGENCY:`, and the commit (blank is the source branch's newest).
Only an emergency administrator can
([the rules](../actions/check-ticket-approval.md#in-an-emergency)). A workflow
that isn't authorized is then reported, and doesn't stop the run.

- **A repo with staging** sets `source-branch: main`, the branch staging runs.
  Only production's `main` moves. Staging can move on after the approval without
  affecting it.
- **A repo without staging** leaves `source-branch: develop`. Development's
  `main` runs nothing there, and moves to the same commit in the same run, so the
  two copies of `main` stay the same.

Don't leave `source-branch: develop` in a repo that has staging: the production
run would move staging's branch too, without its checks.

A stub installed before production took a ticket has no field for one. It still
promotes, with a warning and no approval check, so that a promotion can deliver
its replacement. Install the current one:
`vortex repo gha update` doesn't add the new fields, because the form is in a
block that is yours.

## Installing it

Install with the CLI, from the repo that is adopting it:

```bash
vortex repo gha install promote-to-staging   # writes .github/workflows/vtx-promote-to-staging.yml
vortex repo gha install promote-repo         # writes .github/workflows/vtx-promote-repo.yml
```

Every value resolves from an organization-level Actions variable or from the
event. The one to edit is `source-branch` in `promote-repo`, for a repo with
staging.

The production stub needs, in the production org, the secrets
`VTX_INFRA_PROD_BOT_PAT`, `LINEAR_APPROVAL_CHECK_API_KEY` and `NPM_READ_TOKEN`.

The staging stub needs, in the development org:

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
| `sha` | `""` | For `stg`, or for `prod` in an emergency: the commit to promote. It must be on the source branch, and the target branch must be able to fast-forward to it. Blank, with no ticket, means the source branch's tip as it is when the run starts. |
| `ticket` | `""` | The ticket whose Deploys line names the commit. Required for `prod`, except in an emergency. For `stg` it takes the place of `sha`, and is required when the repo requires approvals for staging. |
| `emergency-reason` | `""` | For `prod`, in an emergency only: why this ships without an approval, starting with `EMERGENCY:`. Only an emergency administrator may, and the caller must show it as the run's title. |
| `infra-data-prod-org` | `""` | The GitHub organization of infra-data-prod, which holds the approver lists. |
| `lfs` | `false` | For `prod`: mirror Git LFS objects to the production repository, before the target branch is pushed there. Leave false unless the repo actually stores binaries through LFS. |
| `cli-version` | `""` | The vortex CLI version to use, such as 1.2.3. Empty: the newest. Production names one. |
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
| `bot-token` | yes | Bot PAT with write on the branches the promotion moves. To `prod`, that is both repositories; to `stg`, the development repository. Plus read on the infra-data repositories and on both repositories' Actions runs. A GITHUB_TOKEN will not do — a push it makes does not trigger the deploys. |
| `linear-api-key` | no | Linear key of the approval check, to read a ticket. |
| `npm-token` | no | Read token for the organization's npm packages, to install the vortex CLI. |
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
