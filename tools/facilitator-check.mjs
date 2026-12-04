// Confere o formato do pagamento contra o facilitator PRÓPRIO (lógica oficial do @x402/evm) e a
// Ethereum Sepolia REAL, só com /verify: nada é liquidado e nenhum gás é gasto (a verificação
// simula o transferWithAuthorization no contrato do USDT).
//
//   1. carteira do relógio (PAYER_PRIVATE_KEY, com USDT): esperado isValid = true
//   2. carteira aleatória, sem USDT: esperado insufficient_balance (todo o resto passou)
//   3. assinatura adulterada: esperado invalid_signature
//
// Uso (na pasta invoice-server/, com o .env da raiz):
//   node --env-file=../.env tools/facilitator-check.mjs
import { createRequire } from "node:module";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const require = createRequire(import.meta.url);
// Módulos compilados do servidor (rode `npm run build` antes).
const { createInvoice, publicInvoice } = require("../dist/invoices/invoice.model");
const { LocalFacilitator } = require("../dist/facilitator/local.facilitator");
const { DEFAULT_RPC_URL } = require("../dist/config/app-config");
const { DOMAIN, TYPES } = require("../dist/token/token");

const rpcUrl = process.env.RPC_URL || DEFAULT_RPC_URL;
// /verify não escreve na chain: qualquer chave serve para montar o facilitator.
const facilitator = new LocalFacilitator(process.env.FACILITATOR_PRIVATE_KEY || generatePrivateKey(), rpcUrl);
const payTo = process.env.PAY_TO || privateKeyToAccount(generatePrivateKey()).address;

async function attempt(label, payer, { tamper } = {}) {
  const invoice = publicInvoice(
    createInvoice({ payer: payer.address, payTo, amount: "10000", description: "teste de formato", ttlSeconds: 3600 }, { nowMs: Date.now(), maxTimeoutSeconds: 120 }),
    Date.now()
  );
  const r = invoice.paymentRequirements;
  const authorization = {
    from: payer.address.toLowerCase(), // como o relógio manda
    to: r.payTo,
    value: r.amount,
    validAfter: "0",
    validBefore: String(Math.floor(Date.now() / 1000) + r.maxTimeoutSeconds),
    nonce: invoice.id,
  };
  let signature = await payer.signTypedData({
    domain: DOMAIN,
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(authorization.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) },
  });
  if (tamper) signature = signature.slice(0, 10) + (signature[10] === "0" ? "1" : "0") + signature.slice(11);
  const out = await facilitator.verify({ x402Version: 2, accepted: r, payload: { authorization, signature } }, r);
  console.log(`${label.padEnd(36)} -> ${JSON.stringify({ isValid: out.isValid, invalidReason: out.invalidReason })}`);
  return out;
}

console.log(`rede eip155:${DOMAIN.chainId} via ${rpcUrl}; token ${DOMAIN.verifyingContract}`);
let ok = true;
if (process.env.PAYER_PRIVATE_KEY) {
  const funded = await attempt("carteira do relógio (com USDT)", privateKeyToAccount(process.env.PAYER_PRIVATE_KEY));
  ok &&= funded.isValid === true;
} else {
  console.log("(sem PAYER_PRIVATE_KEY: pulando o caso com saldo)");
}
const empty = await attempt("carteira aleatória (sem USDT)", privateKeyToAccount(generatePrivateKey()));
ok &&= empty.isValid === false && /insufficient_balance/.test(empty.invalidReason || "");
const bad = await attempt("assinatura adulterada", privateKeyToAccount(generatePrivateKey()), { tamper: true });
ok &&= bad.isValid === false && bad.invalidReason !== empty.invalidReason;

console.log(ok ? "OK: formato e assinatura aceitos pela lógica oficial contra o contrato real" : "ATENÇÃO: resultado inesperado");
process.exit(ok ? 0 : 1);
