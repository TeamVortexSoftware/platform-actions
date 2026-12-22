#!/usr/bin/env bash
# The PR comment for a plan run: what each root module's plan would change, by
# address, with no values.
#
# Env: HEAD_SHA, OUT (plan-roots.sh's directory), OUTCOME (success or not),
#   RUN_URL.
set -euo pipefail

echo "### Plan for \`${HEAD_SHA:0:8}\`"
echo
if [[ "$OUTCOME" != success ]]; then
  echo "**The plan failed, so this commit cannot be applied.** The reason is in [the log](${RUN_URL})."
  exit 0
fi
if [[ ! -s "$OUT/roots.txt" ]]; then
  echo "No root modules change. Once approved, this PR is merged with nothing to apply."
  exit 0
fi
# GitHub refuses a comment over 65,536 characters, so a long plan lists fewer
# lines. The log has every one.
MAX=100
[[ $(wc -l < "$OUT/roots.txt") -le 5 ]] || MAX=20

while IFS= read -r root; do
  [[ -n "$root" ]] || continue
  f="$OUT/$root/fingerprint.json"
  n=$(jq '(.resources | length) + (.outputs | length)' "$f")
  if [[ "$n" == 0 ]]; then
    echo "- \`${root}\`: no changes"
    continue
  fi
  echo
  echo "<details open><summary><code>${root}</code>: ${n} to change</summary>"
  echo
  echo '```'
  jq -r '(.resources[] | "\(.actions | join("/"))  \(.address)"),
         (.outputs[] | "\(.actions | join("/"))  output.\(.name)")' "$f" > "$OUT/lines.txt"
  head -n "$MAX" "$OUT/lines.txt" | cut -c1-100
  if [[ "$n" -gt "$MAX" ]]; then echo "… and $((n - MAX)) more, in the log"; fi
  echo '```'
  echo "</details>"
done < "$OUT/roots.txt"
echo
echo "[Full plans](${RUN_URL}). Approving this PR applies exactly these plans and merges it. If a plan has changed by then, nothing is applied."
