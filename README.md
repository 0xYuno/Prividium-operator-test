# Prividium Core on Besu: who can change the rules and the record?

Four tests of [Prividium Core](https://github.com/matter-labs/prividium-core) in front of Hyperledger Besu, run on 26 December 2026.

## Versions
- Prividium Core commit `4f1347d` (Apache-2.0), `TARGET_CHAIN_TYPE=besu`, single-organization mode plus one organization
- Besu 26.11.3, one QBFT validator, chain ID 7331, zero gas price
- Java 25, Node 22.24.0, pnpm 10.28.1, PostgreSQL 16, solc 0.8.30, viem 2.38.0

## Reproduce (disposable Ubuntu 24.04 machine only)
The scripts drop the database `pvops`, set the local `postgres` password to `postgres`, and stop running Besu and Core processes.

    apt-get install -y openjdk-25-jre-headless postgresql
    npm i -g pnpm@10.28.1
    git clone https://github.com/matter-labs/prividium-core
    (cd prividium-core && git checkout 4f1347d && pnpm install --frozen-lockfile && pnpm --filter @repo/prividium-sdk build)
    curl -LO https://github.com/hyperledger/besu/releases/download/26.11.3/besu-26.11.3.tar.gz && tar xzf besu-26.11.3.tar.gz
    npm install   # in this folder
    ./run.sh ./prividium-core ./besu-26.11.3

Output is written to `results/output.txt`. Addresses, hashes and IDs differ per run.

The reproduce steps have not been replayed on a clean clone. If Core fails to start with ERR_MODULE_NOT_FOUND, build the internal package it names.

## Results
| Test | Observed |
|---|---|
| T1 no login, disclosure flags off and on | `public-check` answers changed from false to true. `eth_chainId` and `eth_blockNumber` answered. Code, calls, balances, transactions, receipts, logs and blocks required authentication in both states. |
| T1b disclosure RPC methods on Besu | Method not found. Core refuses to start with `DISCLOSURE_METHODS_ENABLED=true` for `besu`. |
| T2 API keys | Empty or non-matching IP whitelist and revoked key: rejected. 20+ wrong-key requests added 1 audit row. A key with `org_rpc_access` ran `eth_call` with `from` set to a user of the linked organization, without that user's signature. A key with `full_read_access` could not run those calls but read the transaction and events. |
| T3 amount limit | No amount condition found in the rule schema. A transfer of 1e30 passed a role rule. "Role AND argument 1" on a `uint256` was accepted as a rule and then refused a transfer of 1. A cap in the contract made the over-cap transaction revert. |
| T4 database operator | A role inserted by SQL took effect and was recorded by a trigger. The record could be deleted. With triggers disabled, a grant left no record. An `audit_logs` entry could be rewritten and the API served the new values. |

## Limits
- Open-source Core only. Commercial Prividium components, Prividium Ledger and ZKsync OS chains were not tested.
- The API connected to PostgreSQL as superuser `postgres` (local example setup). A deployment with a restricted database role and external log shipping was not tested. T4 shows what someone with database administrator access can do, not what an API user can do.
- T4 shows that no detection appeared in the audit API responses used here. It does not rule out detection by other tooling.
- One machine, one validator, local network. Nothing about performance or production hardening.
- Results of T2 depend on the permissions and organization links configured in `test.mjs`.
