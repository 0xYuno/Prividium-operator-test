import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import solc from 'solc';
import { createPublicClient, createWalletClient, http, defineChain, encodeFunctionData } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

export const API = 'http://127.0.0.1:8000';
export const chain = defineChain({ id: 7331, name: 'pv', nativeCurrency: { name: 'E', symbol: 'E', decimals: 18 }, rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } } });
export const node = createPublicClient({ chain, transport: http(), pollingInterval: 500 });
// Public development key (Anvil account 9), listed as admin in Core's .env.example. Never use with real funds.
export const admin = privateKeyToAccount('0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6');
export const fresh = () => privateKeyToAccount(generatePrivateKey());

export const out = [];
export const log = (s = '') => { console.log(s); out.push(s); };
export const short = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 230 ? s.slice(0, 230) + '…' : s; };

export async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(API + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
export async function must(method, path, opts) {
  const r = await api(method, path, opts);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
export async function login(account) {
  const m = await must('POST', '/api/siwe-messages', { body: { address: account.address, domain: 'localhost:3000' } });
  const signature = await account.signMessage({ message: m.msg });
  return (await must('POST', '/api/auth/login/crypto-native', { body: { message: m.msg, signature, nonceToken: m.nonceToken } })).token;
}
export async function rpc(method, params = [], opts = {}) {
  const r = await api('POST', '/rpc', { ...opts, body: { jsonrpc: '2.0', id: 1, method, params } });
  if (r.data?.error) return { ok: false, http: r.status, text: `ERROR ${r.data.error.code} ${r.data.error.message}` };
  if (r.data?.result === undefined) return { ok: false, http: r.status, text: `HTTP ${r.status} ${short(r.data)}` };
  return { ok: true, http: r.status, result: r.data.result, text: `OK ${short(r.data.result)}` };
}
export async function sendViaProxy(token, account, to, data) {
  const nonce = await node.getTransactionCount({ address: account.address });
  const raw = await account.signTransaction({ chainId: chain.id, type: 'legacy', gasPrice: 0n, gas: 200000n, nonce, to, data });
  const r = await rpc('eth_sendRawTransaction', [raw], { token });
  if (!r.ok) return r;
  const receipt = await node.waitForTransactionReceipt({ hash: r.result });
  return { ...r, hash: r.result, status: receipt.status, text: `accepted by proxy, mined, status=${receipt.status}` };
}

export function compile() {
  const input = { language: 'Solidity', sources: { 'Cash.sol': { content: fs.readFileSync(new URL('./contracts/Cash.sol', import.meta.url), 'utf8') } }, settings: { evmVersion: 'shanghai', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } };
  return JSON.parse(solc.compile(JSON.stringify(input))).contracts['Cash.sol'];
}
export async function deploy(artifact) {
  const wallet = createWalletClient({ chain, transport: http(), account: fresh() });
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, gasPrice: 0n });
  return (await node.waitForTransactionReceipt({ hash })).contractAddress;
}
export async function direct(address, abi, functionName, args, account = fresh()) {
  const wallet = createWalletClient({ chain, transport: http(), account });
  await node.waitForTransactionReceipt({ hash: await wallet.writeContract({ address, abi, functionName, args, gasPrice: 0n }) });
}
export const enc = (abi, functionName, args) => encodeFunctionData({ abi, functionName, args });
export const sql = (q) => execFileSync('psql', ['-h', 'localhost', '-U', 'postgres', '-d', 'pvops', '-v', 'ON_ERROR_STOP=1', '-At', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' } }).toString().trim();
