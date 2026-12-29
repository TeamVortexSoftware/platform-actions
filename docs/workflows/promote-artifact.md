# Promoting an artifact

**SDLC workflow:** [Artifact promotion](https://github.com/TeamVortexSoftware/platform-repos/blob/main/docs/sdlc/README.md#artifact-promotion).

Copies one artifact's tested files from the development download site to the
production one, from an approved ticket. Nothing is built. It runs in the
production org, and is inert in the development one.

## What it does

```
you dispatch  →  .github/workflows/vtx-promote-artifact.yml
                        ↓  uses:
              platform-actions/.github/workflows/promote-artifact.yml   (all the logic)
                        ↓
              check the ticket is approved for the files on the development site
              keep those files, and use nothing else from here on
              run the repo's own script on them   (only an artifact that names one)
              check the approval again, and stop if the folder on the development
              site changed meanwhile
              copy them to the production site, update feeds last
              clear the CDN, and wait for it
              compare every file the production site serves with what was copied
```

The stub's form has an **Artifact** dropdown and a **Ticket**.
[check-ticket-approval](../actions/check-ticket-approval.md) checks the ticket.
The artifact's folder must hold exactly the files that were approved, so a ticket
for another artifact is refused. Files keep their HTTP headers, and nothing is
deleted from the production site.

**If a new build lands during the run**, before the copy starts, the run stops and
copies nothing, in an emergency too. Get the new files approved, or in an
emergency start it again.

**Re-running a failed run** checks the approval again before anything is copied,
including who pressed re-run.

It runs only from the repo's default branch.

**In an emergency**, leave the ticket blank and give an **emergency reason** that
starts with `EMERGENCY:`. Only an emergency administrator can
([the rules](../actions/check-ticket-approval.md#in-an-emergency)). It ships the
files that are on the development site when the run starts.

## Installing it

From the repo that is adopting it:

```bash
vortex repo gha install promote-artifact   # writes .github/workflows/vtx-promote-artifact.yml
```

Then set, in the stub:

- the options of the form's `artifact`,
- `artifacts`, with an entry for each option, and
- `site`, the production download site's address.

The production org needs the variables and secrets that the stub names.

## The artifacts

`artifacts` is a JSON object, with one entry per option of the form:

```yaml
artifacts: |
    {
      "Mac app": { "folder": "app/mac/", "feeds": ["latest.json", "appcast.xml"] },
      "Windows app": {
        "folder": "app/win/",
        "feeds": ["*/releases.json", "latest.json"],
        "script": "pwsh .github/scripts/sign-for-production.ps1",
        "runner": "windows-latest"
      }
    }
```

| Key | |
| --- | --- |
| `folder` | its folder on both download sites, ending with `/` |
| `feeds` | optional: its update feeds. They are copied after every other file, in this order, so a feed never points to a file that isn't there yet. `*` matches anything |
| `script` | optional: [a script of the repo's own](#a-script-of-the-repos-own) |
| `runner` | optional: the runner the script needs. The default is `ubuntu-latest` |

## A script of the repo's own

For a file that can't ship exactly as it was tested, such as an installer that
has to be signed again. The workflow runs the `script` command between the check
and the copy, from the root of the repo.

- The approved files are in the folder `$ARTIFACT_FILES`. The script changes them
  there, in place. It can't add or remove a file.
- A file that names another file's checksum has to be changed with it.
- If it fails, nothing is copied. The run's log lists each file it changed.
- It has no AWS access. Anything it needs, such as signing credentials, goes in
  the `script-env` secret, one `NAME=value` per line:

```yaml
secrets:
    script-env: |
        SIGNING_USER=${{ secrets.SIGNING_USER }}
        SIGNING_PASSWORD=${{ secrets.SIGNING_PASSWORD }}
```

## Inputs

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-artifact.yml -->
| Input | Default | Description |
| --- | --- | --- |
| `artifact` | _required_ | The artifact to ship: a name in `artifacts`. |
| `artifacts` | _required_ | Every artifact the repo ships, as a JSON object. Each name maps to its `folder` on both download sites, ending with `/`, and optionally its `feeds` (the update feeds, copied last, in this order), its `script` and the `runner` the script needs. |
| `ticket` | `""` | The ticket approved for this release. Required, except in an emergency. |
| `emergency-reason` | `""` | In an emergency only: why this ships without an approval, starting with `EMERGENCY:`. Only an emergency administrator may, and the caller must show it as the run's title. |
| `infra-data-prod-org` | _required_ | The GitHub organization of infra-data-prod, which holds the approver lists. |
| `aws-role` | _required_ | ARN of the AWS role that reads the development download site and writes the production one. |
| `aws-region` | _required_ | The AWS region of the download sites' buckets. |
| `source-bucket` | _required_ | The development download site's bucket. |
| `destination-bucket` | _required_ | The production download site's bucket. |
| `cloudfront-distribution-id` | _required_ | The production download site's CloudFront distribution. |
| `site` | _required_ | The production download site's address, such as `https://downloads.example.com`. |
| `cli-version` | `""` | The vortex CLI version to use, such as 1.2.3. Empty: the newest. Production names one. |
<!-- vtxmd:end -->

## Secrets

<!-- vtxmd:workflow-inputs ../../.github/workflows/promote-artifact.yml section=secrets -->
| Secret | Required | Description |
| --- | --- | --- |
| `bot-token` | yes | Bot PAT that reads infra-data-prod and the calling repository's Actions runs. |
| `linear-api-key` | yes | Linear key of the approval check, to read the ticket. |
| `npm-token` | no | Read token for the organization's npm packages, to install the vortex CLI. |
| `script-env` | no | What the repo's script needs in its environment, one `NAME=value` per line. |
<!-- vtxmd:end -->

## Where things live

- The reusable workflow: `platform-actions/.github/workflows/promote-artifact.yml`
- Its file steps: `platform-actions/actions/artifact-files`
- The stub to install: `platform-actions/workflow-stubs/promote-artifact.yml`
