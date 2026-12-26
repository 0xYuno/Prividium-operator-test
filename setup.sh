#!/usr/bin/env bash
# Disposable Ubuntu 24.04 only. Resets DB "pvops". Usage: ./setup.sh CORE_DIR BESU_DIR
set -eo pipefail
CORE=$(realpath "$1"); BESU=$(realpath "$2"); HERE=$(cd "$(dirname "$0")" && pwd); W=$HERE/work
export JAVA_HOME=/usr/lib/jvm/java-25-openjdk-amd64 BESU_OPTS=-Xmx600m
rm -rf "$W"; mkdir -p "$W"
pkill -f 'org[.]hyperledger[.]besu' || true; pkill -f 'src/[m]ain[.]ts' || true; sleep 2
cat > "$W/qbft.json" <<'J'
{"genesis":{"config":{"chainId":7331,"berlinBlock":0,"londonBlock":0,"shanghaiTime":0,"zeroBaseFee":true,
"qbft":{"blockperiodseconds":2,"epochlength":30000,"requesttimeoutseconds":6}},
"gasLimit":"0x1c9c380","difficulty":"0x1","mixHash":"0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365","alloc":{}},
"blockchain":{"nodes":{"generate":true,"count":1}}}
J
"$BESU/bin/besu" operator generate-blockchain-config --config-file="$W/qbft.json" --to="$W/net" --private-key-file-name=key >/dev/null
KEY=$(ls -d "$W"/net/keys/0x*)/key
nohup "$BESU/bin/besu" --data-path="$W/node" --genesis-file="$W/net/genesis.json" --node-private-key-file="$KEY" \
  --min-gas-price=0 --rpc-http-enabled --rpc-http-host=127.0.0.1 --rpc-http-port=8545 --rpc-http-api=ETH,NET,WEB3,QBFT,DEBUG,TXPOOL \
  --p2p-port=30303 --profile=ENTERPRISE > "$W/besu.log" 2>&1 &
pg_ctlcluster 16 main start || true
su postgres -c "psql -qc \"ALTER USER postgres PASSWORD 'postgres'\""
su postgres -c "psql -qc 'DROP DATABASE IF EXISTS pvops WITH (FORCE)' -c 'CREATE DATABASE pvops'"
APP=$CORE/apps/permissions-api
cp "$APP/.env.example" "$APP/.env"
cat >> "$APP/.env" <<'J'
TARGET_CHAIN_TYPE=besu
SEQUENCER_RPC_URL=http://127.0.0.1:8545
DATABASE_URL=postgres://postgres:postgres@localhost:5432/pvops
AUTH_METHODS=crypto_native
SIWE_CHAIN_ID=7331
FAUCET_ENABLED=false
WALLETS_API_ENABLED=false
LOG_LEVEL=info
J
sed -i "s/^WEBAUTHN_RP_NAME=.*/WEBAUTHN_RP_NAME=LocalTest/" "$APP/.env"
(cd "$APP" && set -a && . ./.env && set +a && pnpm db:migrate > "$W/migrate.log" 2>&1)
(cd "$APP" && nohup "$CORE/node_modules/.bin/tsx" -r dotenv/config src/main.ts > "$W/api.log" 2>&1 &)
for i in $(seq 60); do curl -s -o /dev/null -X POST localhost:8000/rpc -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' && break; sleep 1; done
echo ready
