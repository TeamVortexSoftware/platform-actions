# Applying a root module

**SDLC workflow:** [Automated deployment](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#automated-deployment) and [Production Infrastructure change](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#production-infrastructure-change), in production.

The one way a workflow applies root modules, in every infra-data repo. There are
two ways in:

- **A request.** A deploy, a certificate renewal, a new machine image or the
  nightly drift run asks for one root module to be applied.
- **An approved PR.** A person's change, planned by
  [root-module-plan](root-module-plan.md) and approved by a second person.

## A request

Opening a PR into `main` from a `state-groups/<group>/<root>` branch. The branch
name says which root. Only the opening counts: a later push or a re-opened PR
starts nothing, so a request that failed is made again as a new PR.

What it does:

1. Checks out the repo with its submodules, and signs in to every AWS account
   its `vortex.yml` lists under `behavior.terraform.actions_aws_accounts`.
2. Checks the request (`vortex tfm apply --request`; the rules are in
   `vortex tfm --help`, "Checked applies"). A refused request applies nothing:
   the reason is posted on the PR, and the branch stays for a person.
3. Applies the root, commits what the apply wrote, merges into `main` and
   deletes the branch.

## An approved PR

[root-module-approved](root-module-approved.md) starts it when a `feature/` PR is
approved. It then:

1. Checks the approval (`vortex tfm check-approval`): on the PR's latest commit,
   by someone on the approver list who wrote none of it. The PR's required checks
   must have passed.
2. Fetches the plan that was approved: the fingerprints the plan workflow kept
   for that commit.
3. Locks every root module the PR changes, by creating its
   `state-groups/<group>/<root>` branch. A held one is waited for, up to about
   5 minutes.
4. Rebases the PR onto `main` and plans every root module again. If any plan is
   not the approved one, it applies nothing, releases the locks and says why on
   the PR.
5. Applies them in `vortex.yml` order, commits what the applies wrote, merges the
   PR and releases the locks.

If it fails after it started applying, nothing more is automatic: the locks stay,
the PR stays open, and a person works out what is live.

Root modules that depend on each other go in separate PRs: every plan is made
before anything is applied, so the second one would not see the first.

## Both

One apply per root module, or per PR, at a time, never cancelled, since a stopped apply leaves its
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
- For approved PRs: the [root-module-plan](root-module-plan.md) and
  [root-module-approved](root-module-approved.md) stubs, and `vtx-root-module-plan.yml`
  on the runner group's list.

## Where things live

- The stub: [workflow-stubs/root-module-apply.yml](../../workflow-stubs/root-module-apply.yml)
- The shared action for a request: [actions/root-module-apply/action.yml](../../actions/root-module-apply/action.yml)
- The shared action for an approved PR: [actions/root-module-apply-pr/action.yml](../../actions/root-module-apply-pr/action.yml)
