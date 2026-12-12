#!/usr/bin/env bash
# Typecheck, lint and test every Supabase Edge Function with Deno, the
# runtime they deploy to (audit 2026-12-11 F5). CI runs this in the
# edge-functions job; run it locally with `pnpm functions:check`.
#
# Each function runs from its own directory so its deno.json import map
# applies. Tests get no permissions: handlers take their env, clients and
# fetch as arguments, and only index.ts touches Deno.env. --no-lock: the
# functions pin versions in deno.json and Supabase bundles at deploy, so
# there is no lockfile to keep.
set -euo pipefail

cd "$(dirname "$0")/../supabase/functions"

failed=()
for dir in */; do
  name="${dir%/}"
  # Leading-underscore dirs hold shared code, not functions.
  case "$name" in _*) continue ;; esac
  echo "── $name"
  if ! (cd "$name" && deno check --no-lock index.ts && deno lint && deno test --no-lock); then
    failed+=("$name")
  fi
done

echo "── _test (shared test helpers)"
deno lint _test || failed+=("_test")

if [ "${#failed[@]}" -ne 0 ]; then
  echo "Edge Function checks failed: ${failed[*]}" >&2
  exit 1
fi
echo "All Edge Functions pass deno check, lint and test."
