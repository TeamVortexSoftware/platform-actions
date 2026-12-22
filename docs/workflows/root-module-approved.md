# Starting the apply when a PR is approved

**SDLC workflow:** [Production Infrastructure change](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#production-infrastructure-change).

A relay. When a `feature/` PR into `main` is approved, it starts
[root-module-apply](root-module-apply.md) on `main` with the PR's number, and
does nothing else.

It exists because GitHub runs a review's workflow from the PR's own copy of the
file, and the terraform-infra runner group serves only `main`'s. It holds no AWS
credentials and decides nothing: the apply checks the approval itself.

To start an apply again after a refusal that needed no new commit, run
root-module-apply by hand from the Actions tab with the PR's number. The same
checks apply.

## Installing it

```bash
vortex repo gha install root-module-approved   # writes .github/workflows/vtx-root-module-approved.yml
```

It needs a bot's token that can start a workflow: `VTX_INFRA_PROD_BOT_PAT` in
production, `VTX_INFRA_DEV_BOT_PAT` in development.

## Where things live

- The stub: [workflow-stubs/root-module-approved.yml](../../workflow-stubs/root-module-approved.yml)
