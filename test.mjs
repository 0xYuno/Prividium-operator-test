import fs from 'node:fs';
import * as L from './lib.mjs';
const { log, short, api, must, rpc, sql, node } = L;
const section = (s) => log(`\n=== ${s} ===`);
const art = L.compile();

const T = await L.login(L.admin);
const A = (method, path, body) => must(method, path, { token: T, body });
const role = async (roleName, systemPermissions = []) => (await A('POST', '/api/roles', { roleName, systemPermissions })).id;
const org = await A('POST', '/api/organizations', { name: 'Bank A', defaultRoles: [] });
const officer = await role('officer');
const alice = L.fresh(), mallory = L.fresh(), bankB = L.fresh();
const aliceUser = await A('POST', '/api/users', { displayName: 'alice', roles: [officer], wallets: [alice.address], organizationId: org.id });
const malloryUser = await A('POST', '/api/users', { displayName: 'mallory', roles: [], wallets: [mallory.address] });

const cash = await L.deploy(art.Cash), capped = await L.deploy(art.CappedCash);
const HUGE = 10n ** 30n;
for (const c of [cash, capped]) await L.direct(c, art.Cash.abi, 'mint', [alice.address, HUGE * 2n]);
await L.direct(cash, art.Cash.abi, 'mint', [mallory.address, 500n]);
const contractBody = (address, name, flags = false) => ({ contractAddress: address, abi: JSON.stringify(art.Cash.abi), name, description: null, disclosureStartBlock: '0x0', discloseBytecode: flags, discloseErc20TotalSupply: flags, disclosedAddresses: [] });
for (const [c, n] of [[cash, 'Cash'], [capped, 'CappedCash']]) await A('POST', '/api/contracts', contractBody(c, n));
const permission = (address, signature, selector, accessType, ruleType, extra = {}) =>
  api('POST', '/api/contract-permissions', { token: T, body: { contractAddress: address, methodSelector: selector, functionSignature: signature, accessType, ruleType, roles: [{ id: officer }], ...extra } });
const TRANSFER = 'function transfer(address,uint256)';
let cashRuleId;
for (const c of [cash, capped]) {
  for (const r of [await permission(c, TRANSFER, '0xa9059cbb', 'write', 'checkRole'), await permission(c, 'function balanceOf(address)', '0x70a08231', 'read', 'checkRole')])
    { if (r.status !== 201) throw new Error(JSON.stringify(r.data)); if (c === cash && r.data.accessType === 'write') cashRuleId = r.data.id; }
}
const aliceT = await L.login(alice), malloryT = await L.login(mallory);
const transferData = (to, v) => L.enc(art.Cash.abi, 'transfer', [to, v]);
const seed = await L.sendViaProxy(aliceT, alice, cash, transferData(bankB.address, 100n));
log(`setup: alice (officer, Bank A) sends 100 to bankB: ${seed.text}`);

// ------------------------------------------------------------------ T1
section('T1. What a caller with no login gets');
const anonCalls = [
  ['eth_chainId', []], ['eth_blockNumber', []], ['eth_getCode', [cash, 'latest']],
  ['eth_call', [{ to: cash, data: L.enc(art.Cash.abi, 'totalSupply', []) }, 'latest']],
  ['eth_call', [{ from: alice.address, to: cash, data: L.enc(art.Cash.abi, 'balanceOf', [alice.address]) }, 'latest']],
  ['eth_getBalance', [alice.address, 'latest']], ['eth_getTransactionByHash', [seed.hash]],
  ['eth_getTransactionReceipt', [seed.hash]], ['eth_getLogs', [{ address: cash, fromBlock: '0x0' }]],
  ['eth_getBlockByNumber', ['latest', true]], ['prividium_tokenSupplyDisclosure', [cash]]
];
for (const flags of [false, true]) {
  await A('PUT', `/api/contracts/${cash}`, contractBody(cash, 'Cash', flags));
  log(`-- discloseBytecode=${flags}, discloseErc20TotalSupply=${flags}`);
  for (const p of ['bytecode-disclosure', 'supply-disclosure']) log(`GET public-check/${p}: ${short((await api('GET', `/api/public-check/${p}?address=${cash}`)).data)}`);
  for (const [m, params] of anonCalls) log(`${m}${m === 'eth_call' ? (params[0].from ? ' balanceOf(alice)' : ' totalSupply()') : ''}: ${(await rpc(m, params)).text}`);
}

// ------------------------------------------------------------------ T2
section('T2. Backend API keys');
const day = () => new Date(Date.now() + 86400000).toISOString();
async function app(name, systemPermissions) {
  const roleId = await role(`m2m-${name}`, systemPermissions);
  const a = await A('POST', '/api/m2m-applications', { name, description: name, roles: [{ id: roleId }], organizationIds: [org.id] });
  const k = await A('POST', `/api/m2m-applications/${a.id}/api-keys`, { name, expiresAt: day() });
  return { id: a.id, keyId: k.id, key: k.fullKey };
}
const apps = { 'no system permission': await app('none', []), 'org_rpc_access': await app('orgrpc', ['org_rpc_access']), 'full_read_access': await app('fullread', ['full_read_access']) };
const withKey = (key) => ({ headers: { 'x-api-key': key } });
const probeKey = apps['org_rpc_access'];
const me = async (key) => { const r = await api('GET', '/api/m2m-app-queries/me', withKey(key)); return `HTTP ${r.status} ${short(r.status < 300 ? { name: r.data.name } : r.data.error ?? r.data)}`; };
const listIp = async (id, ip) => A('POST', `/api/m2m-applications/${id}/ip-whitelist`, { ipAddress: ip });
log(`valid key, empty IP whitelist: ${await me(probeKey.key)}`);
const other = await listIp(probeKey.id, '203.0.113.9');
log(`valid key, whitelist = 203.0.113.9 (caller is 127.0.0.1): ${await me(probeKey.key)}`);
await A('DELETE', `/api/m2m-applications/${probeKey.id}/ip-whitelist/${other.id}`);
for (const a of Object.values(apps)) await listIp(a.id, '127.0.0.1');
log(`valid key, whitelist = 127.0.0.1: ${await me(probeKey.key)}`);
const failedRows = () => sql(`select count(*) from audit_logs where action_type ilike '%fail%' and action_details::text ilike '%api%'`);
const before = failedRows();
for (let i = 0; i < 20; i++) await api('GET', '/api/m2m-app-queries/me', withKey(probeKey.key.slice(0, -6) + 'AAAAA' + (i % 10)));
log(`20 requests with a wrong key; last answer: ${await me(probeKey.key.slice(0, -4) + 'zzzz')}`);
log(`failed-API-key rows added to audit_logs: ${Number(failedRows()) - Number(before)}`);
log(sql(`select action_type || ' ' || action_details::text from audit_logs where action_type ilike '%fail%' order by created_at desc limit 1`) || '(no failure row found)');

const calls = [
  ['balanceOf(alice), from=alice (a user of the linked org)', 'eth_call', [{ from: alice.address, to: cash, data: L.enc(art.Cash.abi, 'balanceOf', [alice.address]) }, 'latest']],
  ['balanceOf(bankB), from=alice', 'eth_call', [{ from: alice.address, to: cash, data: L.enc(art.Cash.abi, 'balanceOf', [bankB.address]) }, 'latest']],
  ['balanceOf(mallory), from=mallory (no linked org)', 'eth_call', [{ from: mallory.address, to: cash, data: L.enc(art.Cash.abi, 'balanceOf', [mallory.address]) }, 'latest']],
  ['eth_getTransactionByHash (alice -> bankB)', 'eth_getTransactionByHash', [seed.hash]],
  ['eth_getLogs (all Cash events)', 'eth_getLogs', [{ address: cash, fromBlock: '0x0' }]]
];
for (const [label, a] of Object.entries(apps)) {
  log(`-- key with ${label}`);
  for (const [what, m, p] of calls) {
    const r = await rpc(m, p, withKey(a.key));
    log(`${what}: ${r.ok && m === 'eth_getLogs' ? `OK ${r.result.length} events` : r.text}`);
  }
  log(`GET /api/audit-logs with this key: HTTP ${(await api('GET', '/api/audit-logs', withKey(a.key))).status}`);
}
log(`eth_call from=alice with no key and no login: ${(await rpc('eth_call', calls[0][2])).text}`);
await A('DELETE', `/api/m2m-applications/${probeKey.id}/api-keys/${probeKey.keyId}`);
log(`org_rpc_access key after revocation: ${await me(probeKey.key)}`);

// ------------------------------------------------------------------ T3
section('T3. Can a rule limit the amount?');
const SEL = '0xa9059cbb';
const ruleId = () => cashRuleId;
const body = (extra) => ({ contractAddress: cash, methodSelector: SEL, functionSignature: TRANSFER, accessType: 'write', ruleType: 'checkRole', roles: [{ id: officer }], argumentRestrictions: [], ...extra });
const put = await api('PUT', `/api/contract-permissions/${ruleId()}`, { token: T, body: body({ maxAmount: '1000000', argumentRestrictions: [{ argumentIndex: 1, max: '1000000' }], ruleType: 'checkRole' }) });
log(`update rule with extra fields maxAmount and max=1000000: HTTP ${put.status} ${short(put.data.error ?? { ruleType: put.data.ruleType, argumentRestrictions: put.data.argumentRestrictions })}`);
let s = await L.sendViaProxy(aliceT, alice, cash, transferData(bankB.address, HUGE));
log(`officer sends 1e30 on Cash after that update: ${s.text}`);
const put2 = await api('PUT', `/api/contract-permissions/${ruleId()}`, { token: T, body: body({ ruleType: 'checkRoleAndRestrictArgument', argumentRestrictions: [{ argumentIndex: 1 }] }) });
log(`rule = role AND restrict argument 1 (the uint256 amount): HTTP ${put2.status} ${short(put2.data.error ?? { ruleType: put2.data.ruleType, argumentRestrictions: put2.data.argumentRestrictions })}`);
if (put2.status < 300) log(`officer sends 1 under that rule: ${(await L.sendViaProxy(aliceT, alice, cash, transferData(bankB.address, 1n))).text}`);
await A('PUT', `/api/contract-permissions/${ruleId()}`, body({}));
s = await L.sendViaProxy(aliceT, alice, capped, transferData(bankB.address, 1_000_000n));
log(`CappedCash, officer sends 1000000 (= cap): ${s.text}`);
s = await L.sendViaProxy(aliceT, alice, capped, transferData(bankB.address, 1_000_001n));
log(`CappedCash, officer sends 1000001: ${s.text}`);

// ------------------------------------------------------------------ T4
section('T4. Can the database operator change a rule or the record?');
const mTransfer = transferData(bankB.address, 1n);
const tryMallory = async () => (await L.sendViaProxy(malloryT, mallory, cash, mTransfer)).text;
const dbm = async () => (await A('GET', '/api/audit-logs/db-mutations?limit=200')).items;
const userRoleRows = async () => (await dbm()).filter((r) => r.tableName === 'user_roles' && JSON.stringify(r).includes(malloryUser.id));
const grant = `insert into user_roles (user_id, role_id) values ('${malloryUser.id}', '${officer}')`;
const ungrant = `delete from user_roles where user_id='${malloryUser.id}'`;
const cols = sql(`select string_agg(column_name, ',') from information_schema.columns where table_name='user_roles'`);
log(`user_roles columns: ${cols}`);
log(`mallory (no role) transfers: ${await tryMallory()}`);

sql(grant);
log('\n4a. role granted with SQL, bypassing the API');
log(`mallory transfers: ${await tryMallory()}`);
let rows = await userRoleRows();
log(`db-mutations API rows for this grant: ${rows.length}`);
if (rows[0]) log(short(rows[0]));

log('\n4b. operator deletes the evidence');
const total0 = (await A('GET', '/api/audit-logs/db-mutations?limit=1')).pagination.totalItems;
sql(ungrant);
sql(`delete from db_mutation_audit_logs where table_name='user_roles' and (new_row::text like '%${malloryUser.id}%' or old_row::text like '%${malloryUser.id}%')`);
const after = await api('GET', '/api/audit-logs/db-mutations?limit=200', { token: T });
log(`db-mutations API: HTTP ${after.status}, rows naming this grant: ${(await userRoleRows()).length}, total ${total0} -> ${after.data.pagination.totalItems}`);

log('\n4c. triggers switched off, then the grant');
sql('alter table user_roles disable trigger all');
sql(grant);
log(`mallory transfers: ${await tryMallory()}`);
log(`db-mutations API rows for this grant: ${(await userRoleRows()).length}`);
sql(ungrant);
sql('alter table user_roles enable trigger all');
log(`after removing it and re-enabling triggers, mallory transfers: ${await tryMallory()}`);
log(`db-mutations API rows for this grant: ${(await userRoleRows()).length}`);

log('\n4d. rewrite an existing audit_logs entry');
const all = async () => (await A('GET', '/api/audit-logs?limit=200'));
const list = (await all()).items ?? [];
const target = list.find((r) => r.actionType && r.actionType.includes('role'));
if (target) {
  log(`before: id=${target.id} actionType=${target.actionType} activeUserId=${target.activeUserId}`);
  sql(`update audit_logs set active_user_id='someone-else', action_details='{"edited":true}' where id='${target.id}'`);
  const t2 = (await all()).items.find((r) => r.id === target.id);
  log(t2 ? `after:  id=${t2.id} actionType=${t2.actionType} activeUserId=${t2.activeUserId} details=${short(t2.actionDetails)}` : 'after: not in the list');
} else log(`no role-related entry found; keys: ${short(list[0])}`);
log(`triggers on the audit tables themselves: ${sql(`select count(*) from pg_trigger where not tgisinternal and tgrelid in ('audit_logs'::regclass,'db_mutation_audit_logs'::regclass,'audit_request_log'::regclass)`)}`);
log(`database role used by the API: ${sql(`select current_user || ' superuser=' || rolsuper from pg_roles where rolname=current_user`)}`);
fs.writeFileSync(new URL('./results/output.txt', import.meta.url), L.out.join('\n') + '\n');
