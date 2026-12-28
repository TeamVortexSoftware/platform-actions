# Preparing a production release

**SDLC workflows:** the step that names what ships, in
[Repo promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#repo-promotion),
[Artifact promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#artifact-promotion)
and [Customer package publish](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#customer-package-publish).

A button in the development org that writes the Deploys line at the top of a
release's ticket. People then approve the ticket for exactly that, and the
production workflow ships exactly that. Nothing is committed and nothing ships
from here.

## What it does

The form takes the release, a commit and the ticket. The workflow runs
[`vortex tkt prepare-release`](https://github.com/TeamVortexSoftware/config-utility/blob/main/docs/cli-usage/tkt.md#vortex-tkt-prepare-release),
which works out the line and refuses what can't ship:

| Release | The line names | Commit |
| --- | --- | --- |
| The repo | the commit | Blank is the newest on the branch. In a repo with staging, only the one staging is running |
| A package | the package, its version at that commit, and the commit | Any commit on a branch the package publishes from |
| An artifact | the artifact and the version now on the development download site | None |

Naming something else on the same ticket voids the approvals it had.

## Installing it

```bash
vortex repo gha install prepare-production-release   # writes .github/workflows/vtx-prepare-production-release.yml
```

A repo that ships only itself, without staging, edits nothing. Otherwise, in the
installed file's `vtx:keep` blocks:

- `triggers`: one option for each release the repo ships.
- `inputs`:
  - `releases`: one `Label: name` line for each option that isn't the release's
    own name, such as `Mac observer: observer-mac`. The names are the ones in the
    repo's `production_deployment_artifacts` and `production_deployment_packages`
    in `infra-data-prod`; anything not listed there is refused.
  - `source-branch` and `target-branch`: the same as in the repo's
    [promote-repo](promote-repo.md#to-production) stub.
  - `package-branches`: for a repo with packages, the branches they publish from.
  - `aws-role`: for a repo with artifacts, the role that reads the development
    download site.

It needs these organization secrets, each readable by the repo (listed in
`infra-data-dev/data/core-infra/repos.yml`): `LINEAR_PREPARE_RELEASE_API_KEY`
([Linear, "Prepare release"](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/providers/linear.md#prepare-release))
and `VTX_INFRA_DEV_BOT_PAT`.

## Inputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/prepare-production-release.yml -->
| Input | Default | Description |
| --- | --- | --- |
| `ticket` | _required_ | The ticket of the release, e.g. ops-123. |
| `release` | `""` | What is released: a label from `releases`, or the name of an artifact or package. Blank means the repo. |
| `commit` | `""` | For the repo or a package: the commit to ship. Blank means the tip of the branch. Leave it blank for an artifact. |
| `releases` | `""` | One `Label: name` line for each release the form shows under a label of its own. The name is the artifact's or package's in infra-data-prod, or the repo's. |
| `source-branch` | `develop` | The branch the repo is promoted to production from, as in its promote-repo stub. |
| `target-branch` | `main` | Production's branch, as in the promote-repo stub. When it is the same as source-branch, the repo has staging, and only what staging is running can be named. |
| `package-branches` | `""` | Space-separated branches a package may be published from. Blank means source-branch. |
| `infra-data-prod-org` | _required_ | The GitHub organization of infra-data-prod, which lists what the repo ships. |
| `aws-role` | `""` | Role that reads the development download site. Needed only by a repo that ships artifacts. |
| `aws-region` | `us-east-1` | AWS region to sign in to with aws-role. |
<!-- vtxmd:end -->

## Secrets

<!-- vtxmd:workflow-inputs ../../.github/workflows/prepare-production-release.yml section=secrets -->
| Secret | Required | Description |
| --- | --- | --- |
| `linear-api-key` | yes | Linear key that can write the ticket's description. |
| `bot-token` | yes | Bot PAT that reads infra-data-prod. |
| `npm-token` | no | Read token for the organization's npm packages, to install the vortex CLI. |
<!-- vtxmd:end -->

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/prepare-production-release.yml`
- The stub to install: `platform-actions/workflow-stubs/prepare-production-release.yml`
