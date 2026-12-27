# Planning a PR's root modules

**SDLC workflow:** [Production Infrastructure change](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#production-infrastructure-change).

Plans every root module a person's PR changes, so that a second person can read
what the PR would do before approving it.

## What starts it

A `feature/` PR into `main` that is ready for review, and every push to it. It
always runs `main`'s copy of itself, so a PR can't change how its own plan is
recorded.

## What it does

1. Rebases the PR onto `main`, as the apply will.
2. Plans each root module the PR can affect (`vortex tfm roots --since`).
3. Comments on the PR with each plan as terraform printed it, in a plain-text
   box: from its first result to its `Plan:` line and warnings, without the
   init and refresh lines or color codes. Terraform hides every sensitive value.
   A plan too long for a comment is left to the run's log, by name.
4. Keeps each plan's fingerprint as an artifact of the run. The apply plans again
   and goes ahead only if its fingerprints are the same.

No plan file is kept, because a plan file holds secret values in plain text. The
printed plan isn't kept in the run's artifact either.

A plan that fails means the commit can't be applied. Push a fix.

## Installing it

```bash
vortex repo gha install root-module-plan   # writes .github/workflows/vtx-root-module-plan.yml
```

It runs on the terraform-infra GitHub runners, so their runner group must list
the repo's `vtx-root-module-plan.yml`. It comes with
[root-module-approved](root-module-approved.md) and
[root-module-apply](root-module-apply.md).

## Where things live

- The stub: [workflow-stubs/root-module-plan.yml](../../workflow-stubs/root-module-plan.yml)
- The shared action: [actions/root-module-plan/action.yml](../../actions/root-module-plan/action.yml)
