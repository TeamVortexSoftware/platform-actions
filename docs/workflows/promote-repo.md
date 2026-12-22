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
              check the chosen commit is a develop landing past production's main
              FF main → the chosen commit on the DEVELOPMENT repo
              push main to the development org (origin)
              mirror LFS objects to the PRODUCTION org   (lfs: true only)
              push main to the PRODUCTION org (production remote)
```

You choose the commit to promote with `sha`, a full commit id; blank means
`develop`'s tip as it is when the run starts. The commit must be a landing on
`develop`'s first-parent line: a commit that was `develop`'s HEAD at some
point, never one from inside a pull request. It must also contain production's
`main`, so production only ever moves forward. A rollback is a revert landed on
`develop` and promoted the same way. A commit whose message carries a CI-skip
directive is refused, because GitHub would skip every production deploy on the
push.

The workflow commits nothing and writes nothing to `develop`: it only moves
the two `main` refs to the chosen commit. **Pushing the target branch to the
production organization is what triggers that repo's deploy workflows**, so
what deploys is exactly the commit that was tested and approved. The record of
what shipped is the ticket that approved it and the promotion's Actions run.

Both hops are `--ff-only`. The two branches must never diverge, and a
fast-forward that cannot happen fails loudly rather than inventing a merge
commit.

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
crosses, which branches it moves between, whether LFS objects are
mirrored — sit inside blocks, so a repo on a different progression configures it
here rather than installing a different stub.

Dispatching takes one optional field, `sha`: the commit to promote.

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
| `sha` | `""` | The commit to promote, as a full 40-character id. It must be a landing on the source branch's first-parent line that descends from production's target branch. Blank means the source branch's tip as it is when the run starts. |
| `lfs` | `false` | Mirror Git LFS objects to the production repository, before the target branch is pushed there. Leave false unless the repo actually stores binaries through LFS. |
<!-- vtxmd:end -->

## Secrets

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=secrets -->
| Secret | Required | Description |
| --- | --- | --- |
| `bot-token` | yes | Bot PAT with read on the development repository and write on both repositories' target branch. A GITHUB_TOKEN will not do — a push it makes does not trigger the production deploys. |
<!-- vtxmd:end -->

## Outputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-repo.yml section=outputs -->
| Output | Description |
| --- | --- |
| `promoted-sha` | The commit now on the target branch in both repositories. |
<!-- vtxmd:end -->

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/promote-repo.yml`
- The stub to install: `platform-actions/workflow-stubs/promote-repo.yml` —
  fetched from here by `vortex repo gha install`, so this is the only copy
