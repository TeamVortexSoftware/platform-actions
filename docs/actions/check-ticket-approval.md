# Checking a ticket's approval

**SDLC:** [Ticket approvals](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#ticket-approvals).

`actions/check-ticket-approval` is one step a deployment workflow runs before it
ships anything. It fails the job unless the ticket is approved for exactly what
its Deploys line names, in the environment being deployed to. It works from any
repo, in either GitHub organization.

For staging (`environment: stg`) the required workflows and the number of
approvals are staging's own, from `infra-data-dev`. A repo that requires no
approvals there can be checked by `repo` and `sha`, without a ticket.

The check is `vortex tkt is-approved`; the action only wires it up. What counts
as an approval (the approver lists, how many, the person who started the run,
required workflows) is in the SDLC section above and the command's
[usage page](https://github.com/TeamVortexSoftware/config-utility/blob/main/docs/cli-usage/tkt.md#vortex-tkt-is-approved),
not here.

## What it does

```
setup-vortex-cli                             the CLI, unless it is already on PATH
clone <infra-data-prod-org>/infra-data-prod  into the runner's temp directory, with github-token
  and <infra-data-dev-org>/infra-data-dev    for stg
vortex tkt is-approved <ticket> \            exit 0: the step passes
  --data <clone> --started-by <actor>        anything else: the step and the job fail
```

A clone goes in the runner's temp directory, not the workspace, so the
caller's own checkout is left exactly as it was.

## Using it

```yaml
- name: Check the ticket's approval
  uses: TeamVortexSoftware/platform-actions/actions/check-ticket-approval@<full commit>
  with:
    ticket: ${{ inputs.ticket }}
    infra-data-prod-org: ${{ vars.VTX_INFRA_DATA_PROD_GH_ORG }}
    linear-api-key: ${{ secrets.LINEAR_APPROVAL_CHECK_API_KEY }}
    github-token: ${{ secrets.VTX_INFRA_PROD_BOT_PAT }}   # in TeamVortexSoftware: VTX_INFRA_DEV_BOT_PAT
    npm-token: ${{ secrets.NPM_READ_TOKEN }}
    cli-version: "1.2.3"   # the vortex CLI that decides; empty is the newest
```

In production, name platform-actions at a full commit and the CLI at a version
([pinned stubs](../workflows/README.md#pinned-stubs)).

Put it before the first step that ships, in the same job, so a failed check
stops the job before anything leaves.

A workflow that publishes a package passes its name too:

```yaml
    package: ${{ inputs.package }}
```

The ticket must then name that package, and only an approval of that package at
that version and commit counts. Publish exactly the `version` and `sha` it gives
out. A ticket for a package is refused when `package` is empty, so a workflow
that ships anything else can't run on one.

## In an emergency

An administrator can ship without waiting for an approval. The workflow takes a
written reason and passes it as `emergency-reason`. The action then checks no
ticket and no approval, and passes only when both of these hold:

- **Whoever started the run is an emergency administrator**: on
  `production_emergency_administrators` in `infra-data-prod`, matched by person,
  so any of their GitHub accounts counts
  ([`vortex tkt is-emergency-administrator`](https://github.com/TeamVortexSoftware/config-utility/blob/main/docs/cli-usage/tkt.md#vortex-tkt-is-emergency-administrator)).
- **The run's title starts with `EMERGENCY:`.** That title is what raises the
  alert, so without it the switch is refused. The person types `EMERGENCY:` at
  the start of the reason, and the workflow shows the reason as the title.

It writes the reason and the person in the run's summary, with a reminder of the
ticket and the review that are still owed
([Emergencies](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#emergencies)).
An empty reason means the normal check.

A workflow adds the switch in three places:

```yaml
run-name: ${{ inputs.emergency-reason || format('Promote {0}', inputs.ticket) }}

on:
  workflow_dispatch:
    inputs:
      ticket:
        description: "The approved ticket"
        required: false
      emergency-reason:
        description: "Emergency only, ships without approval: type EMERGENCY: and then why"
        required: false

# and, on the check:
        with:
          ticket: ${{ inputs.ticket }}
          emergency-reason: ${{ inputs.emergency-reason }}
```

`run-name` belongs to the workflow a person starts, so a caller of a shared
workflow sets it in the caller. In an emergency the outputs are empty, because
nothing was approved: the workflow takes what to ship from its own inputs.

## Inputs

The descriptions are in [action.yml](../../actions/check-ticket-approval/action.yml).

| Input | Default |
| --- | --- |
| `ticket` | none: required, except for `stg` with `repo` and `sha` |
| `environment` | `prod` |
| `repo` | none: with a ticket, its Deploys line must name this repo |
| `package` | none: when set, the ticket's Deploys line must name this package |
| `sha` | none: for `stg`, in place of a ticket |
| `started-by` | `github.triggering_actor` |
| `infra-data-prod-org` | _required_: pass `vars.VTX_INFRA_DATA_PROD_GH_ORG` |
| `infra-data-dev-org` | none: required for `stg` |
| `emergency-reason` | none: the normal check |
| `linear-api-key` | _required_ |
| `github-token` | _required_ |
| `npm-token` | none: required unless the CLI is already on PATH |
| `cli-version` | none: the newest; in production, name one |

## Outputs

| Output | |
| --- | --- |
| `sha` | the commit it checked, from the ticket or as given; empty for an artifact |
| `version` | for a package, the version that was approved; empty otherwise |
| `files` | for an artifact, the files that were approved: a JSON array of `{"file", "sha256"}`, each file by its path under the artifact's folder. Ship exactly these, checking each one's SHA-256; empty for a repo or a package |
| `data-dir` | the `infra-data-prod` checkout the check read, for a later step of the same job |

## What the job must have

- **A Linear key.** The organization secret `LINEAR_APPROVAL_CHECK_API_KEY`: a
  key on the devops service account, kept for this check alone
  ([Linear, "Approval check"](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/providers/linear.md#approval-check)).
- **infra-data-prod's organization.** The organization variable
  `VTX_INFRA_DATA_PROD_GH_ORG`, published in both organizations, passed as
  `infra-data-prod-org`. It is an input because a composite action cannot read
  `vars`.
- **A bot token that reads infra-data-prod.** It also
  reads the Actions runs a repo's required workflows are checked against, and
  the calling repo's own run, for an emergency run's title. Each
  organization uses its own bot, so neither org holds the other's token:

  | Org | Secret | Bot |
  | --- | --- | --- |
  | vortex-production | `VTX_INFRA_PROD_BOT_PAT` | vortexprodbot, in the Bots team, which has access |
  | TeamVortexSoftware | `VTX_INFRA_DEV_BOT_PAT` | vortexautobot, an org owner |

  `VTX_INFRA_DEV_BOT_PAT` reaches only the repos listed under it in
  `infra-data-dev/data/core-infra/repos.yml`; a repo adopting the check is
  added there.
- **`gh` on the runner.** Required workflows and an emergency run's title are
  read with it. GitHub's runners have it.
- **AWS credentials, for an artifact.** An artifact's checksum is computed from
  its files on the development download site, with the AWS CLI. The job must
  already carry credentials that can list and read that bucket. A repo SHA
  needs none.
