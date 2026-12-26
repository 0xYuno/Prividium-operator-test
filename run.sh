#!/usr/bin/env bash
# Usage: ./run.sh CORE_DIR BESU_DIR   (disposable Ubuntu 24.04 machine only)
cd "$(dirname "$0")"
./setup.sh "$1" "$2" || exit 1
node test.mjs; status=$?

# Flag check: does Core accept the disclosure RPC methods on a Besu target?
pkill -f 'src/[m]ain[.]ts'; sleep 2
APP=$(realpath "$1")/apps/permissions-api
code=0; (cd "$APP" && DISCLOSURE_METHODS_ENABLED=true timeout 40 "$APP/../../node_modules/.bin/tsx" -r dotenv/config src/main.ts) > work/flag.log 2>&1 || code=$?
{ echo; echo "=== T1b. start Core with DISCLOSURE_METHODS_ENABLED=true on TARGET_CHAIN_TYPE=besu ==="; echo "exit code $code"; grep -ohE 'DISCLOSURE_METHODS_ENABLED is not supported.{0,200}' work/flag.log | head -1; } | tee -a results/output.txt
pkill -f 'org[.]hyperledger[.]besu'
exit $status
