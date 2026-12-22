#!/usr/bin/env bash
# Is this PR one the workflow may apply, and which plan was approved?
#
# Env: PR, DEFAULT_BRANCH, PLAN_WORKFLOW, APPROVED (where the approved plan's
#   artifact goes), GITHUB_REPOSITORY, GITHUB_OUTPUT, GH_TOKEN, RUN_URL.
# Outputs: branch, head-sha.
set -euo pipefail

refuse() {
  gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --body "**Not applied.** $1

Nothing was applied. ${RUN_URL}" || true
  echo "::error::$1"
  exit 1
}

[[ "$PR" =~ ^[1-9][0-9]*$ ]] || { echo "::error::'$PR' is not a PR number."; exit 1; }
pr=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR}")
field() { jq -r "$1" <<<"$pr"; }
branch=$(field .head.ref)
sha=$(field .head.sha)

[[ "$(field .state)" == open ]] || { echo "::error::PR #${PR} is not open."; exit 1; }
[[ "$(field .draft)" == false ]] || refuse "The PR is a draft."
[[ "$(field .base.ref)" == "$DEFAULT_BRANCH" ]] || refuse "The PR does not merge into ${DEFAULT_BRANCH}."
[[ "$(field .head.repo.full_name)" == "$GITHUB_REPOSITORY" ]] || refuse "The PR comes from another repository."
[[ "$branch" == feature/* ]] || refuse "The PR's branch is not a feature/ branch."

verdict=$(vortex tfm check-approval --pr "$PR" --repo "$GITHUB_REPOSITORY") || refuse "${verdict:-The approval could not be checked.}"
echo "$verdict"

# Every required check on the approved commit: this merge goes through the bot,
# which GitHub does not hold to them.
gh pr checks "$PR" --repo "$GITHUB_REPOSITORY" --required || refuse "A required check has not passed on ${sha:0:8}."

# Another workflow could upload an artifact of the same name, so the artifact
# counts only from a successful run of the plan workflow itself.
run=$(gh api "repos/${GITHUB_REPOSITORY}/actions/artifacts?name=root-module-plan-${sha}&per_page=100" \
  --jq '[.artifacts[] | select(.expired | not)] | sort_by(.created_at) | reverse | .[].workflow_run.id' |
  while IFS= read -r id; do
    if gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${id}" | jq -e --arg p ".github/workflows/${PLAN_WORKFLOW}" \
      '(.path | split("@")[0]) == $p and .event == "pull_request_target" and .conclusion == "success"' >/dev/null; then
      echo "$id"
      break
    fi
  done)
[[ -n "$run" ]] || refuse "There is no finished plan for ${sha:0:8}. Push the PR again to get one."
gh run download "$run" --repo "$GITHUB_REPOSITORY" --name "root-module-plan-${sha}" --dir "$APPROVED"
[[ -f "$APPROVED/roots.txt" ]] || refuse "The plan kept for ${sha:0:8} is incomplete."

{
  echo "branch=${branch}"
  echo "head-sha=${sha}"
} >> "$GITHUB_OUTPUT"
