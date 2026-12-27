#!/usr/bin/env bash
# Plan every root the checked-out branch changes, writing each plan's
# fingerprint, readable summary and terraform's own output. The fingerprint and
# summary hold no value; the output is what terraform prints, which hides every
# sensitive value.
#
# Env: DEFAULT_BRANCH, OUT (an empty directory outside the repo).
# Writes: $OUT/roots.txt, in vortex.yml order, and for each root
#   $OUT/<group>/<root>/fingerprint.json, summary.json and plan.txt: the
#   plan's terminal output as plain text, without color codes.
set -euo pipefail

mkdir -p "$OUT"
# The sign-in step's AWS_* variables would win over the profile vortex picks
# per root.
for v in $(env | grep '^AWS_' | cut -d= -f1 || true); do unset "$v"; done

vortex tfm roots --since "origin/${DEFAULT_BRANCH}" --json > "$OUT/roots.json"
jq -r '.[].root' "$OUT/roots.json" > "$OUT/roots.txt"

while IFS= read -r root <&3; do
  [[ -n "$root" ]] || continue
  echo "::group::plan ${root}"
  dir="$OUT/$root"
  mkdir -p "$dir"
  # A plan that has changes exits 1, as a plan that broke does. Only one that
  # worked writes its fingerprint.
  plan=(vortex tfm plan --no-audit --fingerprint "$dir/fingerprint.json" --summary "$dir/summary.json")
  # The log shows each command as it runs, so a reader can run the same plan.
  (cd "state-groups/$root" \
    && echo "\$ cd state-groups/${root}" && echo "\$ vortex tfm init" && vortex tfm init \
    && echo "\$ ${plan[*]}" && "${plan[@]}") 2>&1 \
    | tee "$dir/plan.raw" || true
  echo "::endgroup::"
  # Terraform colors its output for the log; the PR comment needs plain text.
  sed -E $'s/\x1b\\[[0-9;]*[A-Za-z]//g; s/\r$//' "$dir/plan.raw" > "$dir/plan.txt"
  rm -f "$dir/plan.raw"
  if [[ ! -s "$dir/fingerprint.json" || ! -s "$dir/summary.json" ]]; then
    echo "::error::${root} could not be planned. The reason is in this log, under 'plan ${root}'."
    exit 1
  fi
done 3< "$OUT/roots.txt"
