# Detecting drift

**SDLC workflow:** none. It only plans; an apply it requests goes through the
infra-data repo's own apply workflow.

The nightly drift check of an infra-data repo, `infra-data-dev` in development
and `infra-data-prod` in production. It is a complete check: every root in the
repo's `root_module_sequence` is planned, in every account the repo uses. The
only roots left out are the ones the repo's `vortex.yml` declares, and every
run lists them with their reason.

## What it does

1. Checks out the repo it runs in, with its submodules, and signs in to every
   AWS account its `vortex.yml` lists under
   `behavior.terraform.actions_aws_accounts`, with the `terraform` role.
2. Runs `vortex tfm verify --results`, which plans every root in
   `root_module_sequence`, except the ones `vortex.yml` declares left out:
   - a root a `behavior.terraform.drift_check_exclude` entry matches, reported
     as `<root>: skipped (excluded from drift checks: <why>)`;
   - a root with a `why_always_dirty`, reported as
     `<root>: skipped (always dirty: <reason>)`.

   Both go to the run's log and the results file, on every run. They are never
   planned and never counted as drift. A root on disk under `state-groups/`
   that is not in `root_module_sequence` is an error,
   `not in root_module_sequence`, never skipped.
3. Runs `vortex tfm drift-respond` on the results: it requests an apply of each
   drifted root `vortex.yml` allows, reports a root flagged by a hand apply as
   expected, and posts one message to the alerts topic whose first line is
   `No action needed` or `Action needed: N roots`. What each line means, and
   what to do:
   [Drift, in the monitoring runbook](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/monitoring-runbook.md#drift).

Drift alone does not fail the run. A verify that broke before writing its
results does, and so does a response that could not post its message. One run
per repo at a time; a run is never cancelled, since a stopped plan leaves its
state lock behind.

## What starts it

A daily schedule, 09:00 UTC, which verifies every root.

Running it by hand from the Actions tab, from `main`, offers two optional
inputs, which combine:

- `roots`: root modules, space-separated, passed to `--roots`. A root named
  here is planned even if `vortex.yml` leaves it out.
- `match`: a glob over root module paths without `state-groups/`, passed to
  `--match`.

With neither, it is a full run.

## Installing it

```bash
vortex repo gha install job-drift-detection   # writes .github/workflows/vtx-job-drift-detection.yml
```

The values in the installed file's `inputs` block resolve from the
organization's `VTX_INFRA_ENV`, so one file works in either organization:

| Setting | Development | Production |
| --- | --- | --- |
| `alerts-account` | `dev` | `prod-default` |
| `alerts-profile` | `dev-admin` | `prod-default-admin` |
| `bot-user`, `bot-token` | the dev bot user and PAT | the prod bot user and PAT |

`runs-on` is `vtx-amazon-linux-2023-terraform`, the terraform-infra GitHub
runners. Their runner group admits a job only when the workflow file that
defines the job is on its list, and lists only its own organization's
workflows. So, unlike most stubs, this one defines the job itself, and takes
its steps from this repo's `drift-detection` action. The group lists the repo's
`vtx-job-drift-detection.yml`
([GitHub runners](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/platform-construction/github-runners/README.md)).
A reusable workflow here would define the job in this organization's file,
which production's group cannot list.

## What it asks of the repo

- An `infra-as-code` submodule with `.github/actions/setup-vortex-terraform`.
- `data/outputs/aws/core-infra/<alerts-account>/alerting.json`, naming the
  alerts topic (`.slack_alerter.sns_topic_arn.value`).
- In `vortex.yml`: every root in `root_module_sequence`, and the roots to leave
  out matched in `drift_check_exclude`.

## Where things live

- The stub: [workflow-stubs/job-drift-detection.yml](../../workflow-stubs/job-drift-detection.yml)
- The action, which is the job's steps: [actions/drift-detection/action.yml](../../actions/drift-detection/action.yml)
