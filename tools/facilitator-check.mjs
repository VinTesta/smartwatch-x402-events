// Confere o formato do pagamento contra o facilitator REAL (só /verify; nada é liquidado).
//
// Usa uma carteira aleatória, sem fundos: se tudo estiver certo (formato x402 v2, domínio,
// assinatura, destinatário, valor, janela), a única recusa possível é a de saldo. Uma assinatura
// adulterada tem de dar outro motivo, o que mostra que o facilitator chegou a conferir a assinatura.
//
// Uso: node tools/facilitator-check.mjs [url-do-facilitator]
import { createRequire } from "node:module";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const require = createRequire(import.meta.url);
const { createInvoice, publicInvoice } = require("../lib/invoices.js");
const { createFacilitatorClient, DEFAULT_FACILITATOR_URL } = require("../lib/facilitator.js");
const { DOMAIN, TYPES } = require("../lib/invoice.js");

const url = process.argv[2] || DEFAULT_FACILITATOR_URL;
const facilitator = createFacilitatorClient({ url });

const payer = privateKeyToAccount(generatePrivateKey());
const payTo = privateKeyToAccount(generatePrivateKey()).address;
const invoice = publicInvoice(
  createInvoice(
    { payer: payer.address, payTo, amount: "10000", description: "teste de formato", ttlSeconds: 3600 },
    { maxTimeoutSeconds: 120 }
  )
);
const requirements = invoice.paymentRequirements;

async function payloadFor(tamperSignature) {
  const authorization = {
    from: payer.address.toLowerCase(), // como o relógio manda
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: "0",
    validBefore: String(Math.floor(Date.now() / 1000) + requirements.maxTimeoutSeconds),
    nonce: invoice.id,
  };
  let signature = await payer.signTypedData({
    domain: DOMAIN,
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(authorization.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) },
  });
  if (tamperSignature) signature = signature.slice(0, 10) + (signature[10] === "0" ? "1" : "0") + signature.slice(11);
  return { x402Version: 2, accepted: requirements, payload: { authorization, signature } };
}

console.log("facilitator:", url);
const good = await facilitator.verify(await payloadFor(false), requirements);
console.log("pagamento correto, carteira sem fundos ->", JSON.stringify(good));
const bad = await facilitator.verify(await payloadFor(true), requirements);
console.log("assinatura adulterada                 ->", JSON.stringify(bad));

const okFormat = good.isValid === false && /insufficient_balance/.test(good.invalidReason || "");
const sigChecked = bad.isValid === false && bad.invalidReason !== good.invalidReason;
console.log(okFormat && sigChecked ? "OK: formato aceito; só falta saldo" : "ATENÇÃO: resultado inesperado");
process.exit(okFormat && sigChecked ? 0 : 1);
