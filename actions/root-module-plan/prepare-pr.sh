#!/usr/bin/env bash
# Check out a PR's branch at one exact commit, rebased onto the default branch.
# The plan and the apply both use this, so both plan the same tree.
#
# Env: PR_BRANCH, HEAD_SHA, DEFAULT_BRANCH. Run from the infra-data checkout.
set -euo pipefail

git fetch -q origin "+refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}" \
  "+refs/heads/${PR_BRANCH}:refs/remotes/origin/${PR_BRANCH}"
now=$(git rev-parse "refs/remotes/origin/${PR_BRANCH}")
if [[ "$now" != "$HEAD_SHA" ]]; then
  echo "::error::${PR_BRANCH} moved to ${now} since this run was asked for ${HEAD_SHA}. The newer commit has its own run."
  exit 1
fi
git checkout -q -B "$PR_BRANCH" "$HEAD_SHA"
if ! git rebase -q "refs/remotes/origin/${DEFAULT_BRANCH}"; then
  git rebase --abort || true
  echo "::error::${PR_BRANCH} does not rebase onto ${DEFAULT_BRANCH}. Rebase it by hand and push."
  exit 1
fi
git submodule update -q --init --recursive
