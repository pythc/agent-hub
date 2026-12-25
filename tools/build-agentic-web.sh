#!/usr/bin/env bash
# Assemble a portable static bundle from the pinned reference runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=287d599e180256b79786e30e5a435ef6de88050e
source_dir=.local/agentic-web-upstream
output=.local/agentic-web

if ! git -C "$source_dir" cat-file -e "$revision^{commit}" 2>/dev/null; then
  git init -q "$source_dir"
  git -C "$source_dir" fetch --depth=1 https://github.com/cognizant-ai-labs/agentic-web.git "$revision"
fi

mkdir -p "$output/agents"
cp site/*.{html,css,json,js} "$output/"
cp LICENSE NOTICE "$output/"
cp src/ui/assets/agents/{router,worker-blue,worker-sage,worker-clay}.webp "$output/agents/"
git -C "$source_dir" archive "$revision:skills/agentify-website" runtime | tar -x -C "$output"
node tools/patch-agentic-runtime.mjs "$output/runtime/llm.js"
echo "Serve $output/ over HTTP."
