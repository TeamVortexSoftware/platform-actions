#!/usr/bin/env bash
# The PR comment for a plan run: each root module's plan, as terraform printed
# it, in a plain-text box. Terraform hides every sensitive value.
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

# Terraform's plan, without the init and refresh lines before it or the local
# file paths after it: from its first line of results to the rule it draws
# under them.
plan_text() {
  awk '
    !on && /^(Note: Objects have changed outside of Terraform|Terraform used the selected providers|Changes to Outputs:|No changes\.)/ { on = 1 }
    on && (/^─────/ || /^Command exited with code/ || /^Saved the plan to/) { exit }
    on { print }
  ' "$1" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}'
}

# GitHub refuses a comment over 65,536 characters. A plan that doesn't fit is
# left to the log, by name.
BUDGET=60000
unchanged=()

while IFS= read -r root; do
  [[ -n "$root" ]] || continue
  f="$OUT/$root/fingerprint.json"
  text=$(plan_text "$OUT/$root/plan.txt")
  n=$(jq '(.resources | length) + (.outputs | length)' "$f")
  if [[ "$n" == 0 ]]; then
    unchanged+=("$root")
    continue
  fi
  echo
  counts=$(grep -m1 '^Plan:' <<<"$text" || echo "${n} to change")
  echo "<details open><summary><code>${root}</code>: ${counts}</summary>"
  echo
  if [[ -z "$text" ]]; then
    echo "Terraform's output is in [the log](${RUN_URL}), under \`plan ${root}\`."
  elif (( ${#text} > BUDGET )); then
    echo "Too long for a comment. Terraform's output is in [the log](${RUN_URL}), under \`plan ${root}\`."
  else
    BUDGET=$((BUDGET - ${#text}))
    echo '````text'
    printf '%s\n' "$text"
    echo '````'
  fi
  echo
  echo "</details>"
done < "$OUT/roots.txt"
if (( ${#unchanged[@]} )); then
  echo
  echo "**No changes:**"
  echo
  printf -- '- `%s`\n' "${unchanged[@]}"
fi
echo
echo "[CI log (full plan)](${RUN_URL}). Approving this PR applies exactly these plans and merges it. If a plan has changed by then, nothing is applied."
