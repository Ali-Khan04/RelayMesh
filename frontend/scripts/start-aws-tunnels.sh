#!/usr/bin/env bash
set -euo pipefail
KEY="$HOME/.ssh/relaymesh-deploy-key.pem"
if [[ ! -f "$KEY" ]]; then echo "SSH key not found: $KEY"; exit 1; fi
start_tunnel() {
  local port="$1" host="$2" remote="$3"
  if curl -fsS --max-time 1 "http://127.0.0.1:${port}/health" >/dev/null 2>&1 || \
     curl -fsS --max-time 1 "http://127.0.0.1:${port}/-/healthy" >/dev/null 2>&1; then
    echo "Port $port already responds; leaving it alone."
    return
  fi
  ssh -fNT -i "$KEY" -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=60 -L "127.0.0.1:${port}:127.0.0.1:${remote}" "$host"
}
start_tunnel 19101 3.235.9.7 9101
start_tunnel 19102 3.235.9.7 9102
start_tunnel 19104 3.235.9.7 9104
start_tunnel 19103 98.82.32.66 9103
start_tunnel 19105 98.82.32.66 9105
start_tunnel 19106 98.82.32.66 9106
echo "Health tunnels established."
