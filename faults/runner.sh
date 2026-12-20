#!/usr/bin/env bash
set -euo pipefail
mkdir -p results/faults
for run in 1 2 3 4 5; do
  echo "Fault campaign run $run: reset databases, start a fixed-rate k6 campaign, inject at 30s, heal at 60s, then reconcile."
  echo "This starter intentionally does not claim to automate the full campaign yet."
done
