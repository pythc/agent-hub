#!/usr/bin/env bash
# Start an empty KV cache for each arm. Keep stdout machine-readable.
set -euo pipefail
: "${MODEL:?Set MODEL to the Qwen GGUF path}"
: "${LLAMA_SERVER:?Set LLAMA_SERVER to the llama-server executable}"
cd "$(dirname "$0")/../../.."
if curl -s --max-time 2 http://127.0.0.1:17991/health >/dev/null; then
  echo 'Port 17991 is already in use.' >&2
  exit 1
fi
stop_server() {
  if [[ -n "${pid:-}" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
    pid=
  fi
}
trap stop_server EXIT
for arm in off on; do
  "$LLAMA_SERVER" -m "$MODEL" -a Qwen3-0.6B -c 16384 -np 1 -t 4 --reasoning off \
    --host 127.0.0.1 --port 17991 >&2 &
  pid=$!
  for _ in {1..120}; do
    kill -0 "$pid"
    if curl -sf --max-time 2 http://127.0.0.1:17991/health >/dev/null; then break; fi
    sleep 1
  done
  kill -0 "$pid"
  curl -fsS --max-time 2 http://127.0.0.1:17991/health >/dev/null
  node --import tsx/esm tools/benchmarks/contextcon/run.mjs "$arm"
  stop_server
done
