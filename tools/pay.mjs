// Fluxo completo contra um servidor real, pagando com uma carteira viem (sem o relógio):
//   POST /invoice -> GET /invoice -> POST /invoice/{id}/payment sem header (402)
//   -> assina a autorização EIP-3009 -> POST com PAYMENT-SIGNATURE -> 200 + transação
// Serve para provar servidor + facilitator + Base Sepolia antes de envolver o relógio.
//
// A carteira precisa de USDT (contracts/USDT.sol) na Ethereum Sepolia; gás não, quem paga é o
// facilitator. Chaves e URL vêm do ambiente (o .env da raiz) para não ficarem no histórico do shell:
//   PAYER_PRIVATE_KEY, MERCHANT_API_KEY, SERVER_URL (os argumentos têm prioridade)
//
//   node --env-file=../.env tools/pay.mjs [--server URL] [--api-key KEY] [--pay-to 0x..] [--amount 10000]
import { parseArgs } from "node:util";
import { privateKeyToAccount } from "viem/accounts";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: process.env.SERVER_URL },
    "api-key": { type: "string", default: process.env.MERCHANT_API_KEY },
    "pay-to": { type: "string" },
    amount: { type: "string", default: "10000" },
    description: { type: "string", default: "Pagamento de teste (tools/pay.mjs)" },
  },
});
if (!args.server || !args["api-key"] || !process.env.PAYER_PRIVATE_KEY) {
  console.error("uso: node --env-file=../.env tools/pay.mjs [--server URL] [--api-key KEY] [--pay-to 0x..] [--amount 10000]\n(precisa de PAYER_PRIVATE_KEY, MERCHANT_API_KEY e SERVER_URL no ambiente ou nos argumentos)");
  process.exit(2);
}
const base = args.server.replace(/\/+$/, "");
const account = privateKeyToAccount(process.env.PAYER_PRIVATE_KEY);
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));
const t0 = Date.now();
const lap = (label) => console.log(`[${String(Date.now() - t0).padStart(6)} ms] ${label}`);

// 1. cria
let res = await fetch(base + "/invoice", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${args["api-key"]}` },
  body: JSON.stringify({
    payer: account.address,
    ...(args["pay-to"] ? { payTo: args["pay-to"] } : {}),
    amount: args.amount,
    description: args.description,
  }),
});
let body = await res.json();
if (res.status !== 201) throw new Error("POST /invoice: " + res.status + " " + JSON.stringify(body));
const created = body.invoice;
lap(`cobrança criada ${created.id} (aviso: ${JSON.stringify(body.notification)})`);

// 2. lista
res = await fetch(`${base}/invoice?payer=${account.address}&status=pending`);
body = await res.json();
const invoice = body.invoices.find((i) => i.id === created.id);
if (!invoice) throw new Error("a cobrança criada não apareceu em GET /invoice");
lap(`GET /invoice: ${body.count} pendente(s); relógio do servidor ${body.now} (local ${Math.floor(Date.now() / 1000)})`);

// 3. sem pagamento: 402
const payUrl = `${base}/invoice/${invoice.id}/payment`;
res = await fetch(payUrl, { method: "POST" });
const required = unb64(res.headers.get("payment-required"));
lap(`sem header: HTTP ${res.status}, accepts = ${JSON.stringify(required.accepts[0])}`);
const requirements = required.accepts[0];

// 4. assina (mesmo formato do cliente oficial e do relógio)
const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: "0",
  validBefore: String(Math.floor(Date.now() / 1000) + requirements.maxTimeoutSeconds),
  nonce: invoice.id,
};
const signature = await account.signTypedData({
  domain: {
    name: requirements.extra.name,
    version: requirements.extra.version,
    chainId: Number(requirements.network.split(":")[1]),
    verifyingContract: requirements.asset,
  },
  types: {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  },
  primaryType: "TransferWithAuthorization",
  message: { ...authorization, value: BigInt(authorization.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) },
});
lap("autorização assinada");

// 5. paga
res = await fetch(payUrl, {
  method: "POST",
  headers: { "PAYMENT-SIGNATURE": b64({ x402Version: 2, accepted: requirements, payload: { authorization, signature } }) },
});
body = await res.json();
lap(`pagamento: HTTP ${res.status}`);
if (res.status !== 200) {
  console.error(JSON.stringify(body, null, 2));
  process.exit(1);
}
const receipt = unb64(res.headers.get("payment-response"));
console.log("PAYMENT-RESPONSE:", JSON.stringify(receipt));
console.log("transação: https://sepolia.etherscan.io/tx/" + receipt.transaction);
