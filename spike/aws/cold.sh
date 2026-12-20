#!/usr/bin/env bash
# usage: cold.sh <function> <n>  forces a cold start by changing an env var, invokes, prints REPORT line
fn=$1; n=${2:-5}
for i in $(seq 1 $n); do
  aws lambda update-function-configuration --function-name $fn --environment "Variables={COLD=$RANDOM$i}" >/dev/null
  aws lambda wait function-updated --function-name $fn
  aws lambda invoke --function-name $fn --payload '{}' --cli-binary-format raw-in-base64-out --log-type Tail --query LogResult --output text /tmp/out-$fn.json | base64 -d | grep REPORT | sed "s/^/$fn #$i /"
done
