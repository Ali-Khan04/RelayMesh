#!/usr/bin/env bash
set -euo pipefail
curl -fsS -X PUT http://127.0.0.1:3100/config -H 'Content-Type: application/json' -d '{"timeoutRate":0.03,"chargeAfterTimeoutRate":0.50,"latencyMs":25}'
