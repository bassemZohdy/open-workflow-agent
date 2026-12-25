#!/usr/bin/env bash
# Validates Kubernetes manifests with kubeconform, which downloads its schemas while it runs.
# Only a failed download is tried again; the cache keeps what an earlier attempt already got.
set -euo pipefail

cache="$(mktemp -d)"
output="$(mktemp)"
trap 'rm -rf "$cache" "$output"' EXIT

for delay in ${OWA_SCHEMA_RETRY_DELAYS:-5 15 30} last; do
  if kubeconform -strict -summary -kubernetes-version 1.31.0 -cache "$cache" "$@" > "$output" 2>&1; then
    cat "$output"
    exit 0
  fi
  cat "$output"
  if [ "$delay" = last ] || ! grep -q "downloading schema" "$output"; then
    exit 1
  fi
  echo "Schema download failed; trying again in ${delay}s."
  sleep "$delay"
done
