# Applying a root module

**SDLC workflow:** [Automated deployment](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#automated-deployment), in production.

The one way automation applies a root module, in every infra-data repo. A
deploy, a certificate renewal, a new machine image or the nightly drift run asks
for an apply; this workflow does it.

## What starts it

Opening a PR into `main` from a `state-groups/<group>/<root>` branch. The branch
name says which root. Only the opening counts: a later push or a re-opened PR
starts nothing, so a request that failed is made again as a new PR.

## What it does

1. Checks out the repo with its submodules, and signs in to every AWS account
   its `vortex.yml` lists under `behavior.terraform.actions_aws_accounts`.
2. Checks the request (`vortex tfm apply --request`; the rules are in
   `vortex tfm --help`, "Checked applies"). A refused request applies nothing:
   the reason is posted on the PR, and the branch stays for a person.
3. Applies the root, commits what the apply wrote, merges into `main` and
   deletes the branch.

One apply per root at a time, never cancelled, since a stopped apply leaves its
state lock behind. When one gets stuck:
[Stuck deployments](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/stuck-deployments.md).

## Why the job is in the stub

A GitHub runner group admits a job by the file that defines it, and can list
only its own organization's workflows. So this stub defines the job, and its one
real step calls the shared action, which holds everything the apply does. A
change to the action reaches every infra-data repo with no change to the repo.

## Installing it

```bash
vortex repo gha install root-module-apply   # writes .github/workflows/vtx-root-module-apply.yml
```

The same file works in either organization. The runner is the stub's `runner`
block: `vtx-amazon-linux-2023-terraform`, the terraform-infra GitHub runners.
Their runner group admits only the workflows it lists, so it lists the repo's
`vtx-root-module-apply.yml`
([GitHub runners](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/platform-construction/github-runners/README.md)).
On any other runner, an account that has only a Terraform role is skipped, and
its roots can't be applied.

## What it asks of the repo

- An `infra-as-code` submodule with `.github/actions/setup-vortex-terraform` and
  `.github/actions/process-root-module`.
- In `vortex.yml`: the kinds of request each root accepts (`auto_apply`).
- The secrets `SSH_PRIVATE_KEY` and `NPM_READ_TOKEN`.

## Where things live

- The stub: [workflow-stubs/root-module-apply.yml](../../workflow-stubs/root-module-apply.yml)
- The shared action: [actions/root-module-apply/action.yml](../../actions/root-module-apply/action.yml)
