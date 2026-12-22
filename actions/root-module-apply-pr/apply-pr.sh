#!/usr/bin/env bash
# Apply an approved PR: lock every root it changes, plan each again, and only
# if every plan is the one approved, apply them in vortex.yml order and merge.
#
# Env: PR, PR_BRANCH, HEAD_SHA, DEFAULT_BRANCH, GITHUB_REPOSITORY, GH_TOKEN,
#   APPROVED (the plan run's artifact), OUT (an empty directory outside the
#   repo), PLAN_SCRIPTS (the root-module-plan action's directory), RUN_URL,
#   LOCK_TRIES and LOCK_WAIT (optional: how long to wait for a held root).
set -euo pipefail

TRAILER="Hand-applied-from"
LOCKS=()        # "<branch> <commit>" of each lock this run took
APPLYING=false  # true once an apply may have changed something live

say() { gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --body "$1" || true; }

release_locks() {
  local l
  for l in ${LOCKS[@]+"${LOCKS[@]}"}; do
    git push -q --force-with-lease="refs/heads/${l% *}:${l#* }" origin ":refs/heads/${l% *}" ||
      echo "::warning::Could not release ${l% *}."
  done
}

# Before anything is applied, a failure releases what this run locked. After
# that the locks stay: live may be ahead of the default branch, and a person
# has to work out by how much.
finish() {
  local rc=$?
  [[ $rc -eq 0 ]] && return
  if [[ "$APPLYING" == true ]]; then
    say "**This run failed after it started applying.** Some of this PR may be live. Its root modules stay locked and the PR stays open until a person has looked: ${RUN_URL}"
  else
    release_locks
  fi
}
trap finish EXIT

refuse() {
  say "**Not applied.** $1

Nothing was applied. ${RUN_URL}"
  echo "::error::$1"
  exit 1
}

# One commit on the default branch's tree, naming the branch that holds the
# root: the flag 'vortex tfm apply' pushes, so that it finds the root already
# held by this branch. The push only creates, so two runs cannot both win.
take_lock() {
  local lock="state-groups/$1" commit try
  commit=$(git commit-tree "origin/${DEFAULT_BRANCH}^{tree}" -p "origin/${DEFAULT_BRANCH}" \
    -m "Lock ${lock}: applying PR #${PR}" -m "${TRAILER}: ${PR_BRANCH}")
  for ((try = 1; try <= ${LOCK_TRIES:-10}; try++)); do
    if git push -q --force-with-lease="refs/heads/${lock}:" origin "${commit}:refs/heads/${lock}"; then
      LOCKS+=("${lock} ${commit}")
      return 0
    fi
    echo "${lock} is held (attempt ${try})"
    sleep "${LOCK_WAIT:-30}"
  done
  return 1
}

"$PLAN_SCRIPTS/prepare-pr.sh"

while IFS= read -r root <&3; do
  [[ -n "$root" ]] || continue
  take_lock "$root" || refuse "\`${root}\` is held by something else: its branch \`state-groups/${root}\` exists."
done 3< "$APPROVED/roots.txt"

"$PLAN_SCRIPTS/plan-roots.sh"

if ! diff -u "$APPROVED/roots.txt" "$OUT/roots.txt"; then
  refuse "The PR now changes different root modules than the ones approved. Push it again to get a new plan."
fi
changed=""
while IFS= read -r root <&3; do
  [[ -n "$root" ]] || continue
  if [[ "$(jq -er .digest "$APPROVED/$root/fingerprint.json")" != "$(jq -er .digest "$OUT/$root/fingerprint.json")" ]]; then
    changed="${changed} \`$root\`"
  fi
done 3< "$OUT/roots.txt"
if [[ -n "$changed" ]]; then
  refuse "The plan is no longer the one approved, for:${changed}. Push the PR again to get a new plan, and approve that."
fi

# The plans' own hooks wrote run-files. The applies write them again.
git reset -q --hard
git clean -fdq

for v in $(env | grep '^AWS_' | cut -d= -f1 || true); do unset "$v"; done
while IFS= read -r root <&3; do
  [[ -n "$root" ]] || continue
  if jq -e '(.resources | length) + (.outputs | length) == 0' "$OUT/$root/fingerprint.json" >/dev/null; then
    echo "${root}: nothing to apply"
    continue
  fi
  echo "::group::apply ${root}"
  before=$APPLYING
  APPLYING=true
  rc=0
  (cd "state-groups/$root" && vortex tfm apply --new-log --auto-approve \
    --expect-fingerprint "$APPROVED/$root/fingerprint.json") || rc=$?
  echo "::endgroup::"
  if [[ $rc -eq 3 && "$before" == false ]]; then
    # Exit 3 means this root was not touched, and none came before it.
    APPLYING=false
    refuse "\`${root}\`'s plan changed just before its apply."
  fi
  [[ $rc -eq 0 ]] || exit "$rc"
  cp "$OUT/$root/fingerprint.json" "state-groups/$root/PLAN-FINGERPRINT.json"
  cp "$OUT/$root/summary.json" "state-groups/$root/PLAN-SUMMARY.json"
done 3< "$OUT/roots.txt"

if [[ -n "$(git -C infra-as-code status --porcelain)" ]]; then
  echo "::error::The apply changed files in infra-as-code. They cannot be committed from here."
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  git add -A
  git commit -q -m "root-module-apply: run-files of PR #${PR}"
fi

merged=false
for try in 1 2 3 4 5; do
  git fetch -q origin "+refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}"
  git checkout -q -B "$DEFAULT_BRANCH" "refs/remotes/origin/${DEFAULT_BRANCH}"
  git merge -q --no-ff "$PR_BRANCH" -m "Merge pull request #${PR} from ${PR_BRANCH}"
  # Both at once: GitHub marks the PR merged when its own head is on the
  # default branch. The lease refuses if someone pushed to the PR meanwhile.
  if git push -q --atomic --force-with-lease="refs/heads/${PR_BRANCH}:${HEAD_SHA}" origin \
    "${PR_BRANCH}:refs/heads/${PR_BRANCH}" "${DEFAULT_BRANCH}:refs/heads/${DEFAULT_BRANCH}"; then
    merged=true
    break
  fi
  echo "Push ${try} was refused; trying again on the latest ${DEFAULT_BRANCH}."
  sleep 3
done
if [[ "$merged" != true ]]; then
  echo "::error::Could not merge PR #${PR}."
  exit 1
fi

release_locks
echo "PR #${PR} applied and merged."
