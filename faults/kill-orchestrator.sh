#!/usr/bin/env bash
set -euo pipefail
docker kill ce439-orchestrator 2>/dev/null || true
