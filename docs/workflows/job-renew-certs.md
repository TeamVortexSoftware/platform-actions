# Renewing certificates

**SDLC workflow:** [Automated deployment](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#automated-deployment), in production.

A daily job that keeps the platform's TLS certificates from expiring. A root
that holds certificates re-issues one on any apply inside the renewal window.
Nothing else applies those roots on a schedule, so this job requests the apply.
It knows nothing about what issues a certificate.

## What it does

1. Finds every root in the infra-data repo it runs in (`infra-data-dev` in
   development, `infra-data-prod` in production) whose `OUTPUT.json` has a
   top-level `certificates` entry: each certificate's `not_after`, in the shape
   config-utility's `RootCertificates` schema defines.
2. A root is due when any of its certificates expires within
   `general.certificate_renewal_days` in that repo's `data/core-infra/core.yml`,
   the same value the roots renew by.
3. For each due root, writes `job-renew-certs.json` into the root as
   `{ "sha": <commit the job ran from>, "run": <link to the run> }` on a branch
   named after the root, `state-groups/<group>/<root>`, and opens a PR. That
   starts the infra-data repo's [root module apply](root-module-apply.md), which applies
   the root, commits its run-files and merges — the same path a service deploy
   takes. The job itself never applies.

If a root's branch already exists, an apply of it is in flight or stuck, or
someone applied it by hand and has not merged: the job leaves it, requests the
others, and fails the run so it is seen. A hand apply flags its root
([working-with-claude.md, step 4](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/working-with-claude.md#4-apply-infrastructure-tickets-only)):
the branch is then a flag, one commit whose `Hand-applied-from:` trailer names
the feature branch, and the failure names that branch. The root is asked for
again on the next run.

## What starts it

A daily schedule, 14:17 UTC. A day's run that finds nothing due does nothing.

Running it by hand from the Actions tab offers a **force** checkbox, which
requests an apply of every certificate root, due or not. An apply outside the
window re-issues nothing; it is how the whole path is tested.

## Installing it

It is installed in each infra-data repo, `infra-data-dev` and
`infra-data-prod`, and works on the repo it runs in:

```bash
vortex repo gha install job-renew-certs   # writes .github/workflows/vtx-job-renew-certs.yml
```

Two values in the installed file's `vtx:keep` blocks are then set:

- `triggers`: the cron runs daily, `"17 14 * * *"`.
- `inputs`: `infra-repo: ${{ github.repository }}`, so the job works on its own
  repo.

The bot user and secrets resolve from organization variables and secrets, as
[job-apply-images](job-apply-images.md) does in the same repos.

## Where things live

- The stub: [workflow-stubs/job-renew-certs.yml](../../workflow-stubs/job-renew-certs.yml)
- The reusable workflow: [.github/workflows/job-renew-certs.yml](../../.github/workflows/job-renew-certs.yml)
