#!/usr/bin/env bash
# Plan every root the checked-out branch changes, writing each plan's
# fingerprint and readable summary. Neither holds a value.
#
# Env: DEFAULT_BRANCH, OUT (an empty directory outside the repo).
# Writes: $OUT/roots.txt, in vortex.yml order, and for each root
#   $OUT/<group>/<root>/fingerprint.json and summary.json.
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
  (cd "state-groups/$root" && vortex tfm init && vortex tfm plan --no-audit \
    --fingerprint "$dir/fingerprint.json" --summary "$dir/summary.json") || true
  echo "::endgroup::"
  if [[ ! -s "$dir/fingerprint.json" || ! -s "$dir/summary.json" ]]; then
    echo "::error::${root} could not be planned. The reason is in this log, under 'plan ${root}'."
    exit 1
  fi
done 3< "$OUT/roots.txt"
