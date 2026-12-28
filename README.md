# platform-actions

Shared GitHub Actions code for the Vortex platform — reusable workflows and
composite actions called by workflows in the platform repos and the service
repos.

Part of the [platform-repos](https://github.com/TeamVortexSoftware/platform-repos)
umbrella, where it is incorporated as a git submodule; see that repo's `docs/`
hub for platform-wide documentation.

## Docs

How to call what lives here — the caller stub, inputs, secrets and failure modes
— is documented beside the workflow it describes:

- [Workflow stubs](docs/workflows/README.md) — what every
  workflow stub has in common, and how a stub is installed and kept current
- [repo-verify](docs/workflows/repo-verify.md) — `repo-verify.yml`, the shared
  pull-request verification workflow
- [Promoting a repo](docs/workflows/promote-repo.md) — `promote-repo.yml`, the
  shared promotion workflow, to staging and to production
- [Preparing a production release](docs/workflows/prepare-production-release.md) —
  `prepare-production-release.yml`, which names what ships on the release's ticket
- [Releasing artifacts](docs/workflows/repo-release.md) —
  `repo-release.yml`, the shared release workflow
- [Renewing certificates](docs/workflows/job-renew-certs.md) —
  `job-renew-certs.yml`, the weekly certificate renewal job
- [Checking a ticket's approval](docs/actions/check-ticket-approval.md) —
  `actions/check-ticket-approval`, the step a production deployment runs first

Platform-wide context those docs assume — what the `vortex:*` script targets
mean, why production lives in a second organization — stays in the umbrella's
docs hub.

## Dependency remediation verification

The repository-owned fast gate for automated dependency changes is:

```bash
pnpm run test:dependabot
```

Run it after a frozen pnpm install. It verifies that the `vortex` CLI on
PATH starts (this repo deliberately carries no copy of it in `node_modules`),
regenerates the repository's Markdown contracts, and rejects generated Markdown
drift.

## Workflow stubs

`workflow-stubs/` holds the caller workflow each consuming repo installs. This is
the **only** copy — the vortex CLI fetches them from here rather than bundling
its own, so there is nothing to keep in step:

```bash
vortex repo gha list                  # what is on offer, and what a repo has
vortex repo gha install repo-verify   # writes .github/workflows/vtx-repo-verify.yml
vortex repo gha update                # keeps every installed stub current
```

Every value that can be pre-set comes from an organization-level Actions
variable, so a stub goes in unedited. What a repo may change is fenced by
`# vtx:keep <name>` … `# vtx:end` blocks: content inside a block is the repo's,
everything outside it is refreshed on every apply.

Inside the settings block that split is finer, and it has to be: the **values**
are the repo's, but **which settings exist** is the workflow's. An update adds any
setting the called workflow declares and the file lacks, at that workflow's own
default, and removes any it no longer declares. A setting the callee does not
declare is not a choice a repo made — GitHub rejects the whole workflow file over
it — so a stub gains and loses settings on its own while anything the repo has set
is left alone.

### How a stub is named where it lands

A consuming repo installs a stub under a fixed name, so that every shared
workflow is recognisable as one at a glance:

| | |
| --- | --- |
| file | `.github/workflows/vtx-<shared-workflow-name>.yml` |
| `name:` | `[VTX] <Title Case Name>` |

So `repo-verify.yml` is installed as `vtx-repo-verify.yml`, named
`[VTX] Repo Verify`.

The `vtx-` prefix sorts every shared workflow together in the directory listing
and in the Actions sidebar; the `[VTX]` display prefix does the same on a pull
request's check list. In a service repo carrying forty workflows of its own,
that is the difference between "which of these are ours" being obvious and
being a question.

**This repository is public.** Keep organization names, domains, secret paths,
account aliases and role names out of these files; pass them in from the calling
repo. See `CLAUDE.md`.
