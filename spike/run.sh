#!/usr/bin/env bash
# usage: spike/run.sh <binary> <port> <event json>...   runs binary against mock Runtime API
bin=$1; port=$2; shift 2
export AWS_LAMBDA_RUNTIME_API=127.0.0.1:$port _HANDLER=${HANDLER:-index.handler} AWS_LAMBDA_FUNCTION_NAME=f
bun "$(dirname "$0")/mock.ts" $port "$@" &
mp=$!
sleep 0.5
timeout 20 "$bin" 2>&1 | head -30
wait $mp
