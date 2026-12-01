// Conferência local de um pagamento x402 contra a cobrança, ANTES de chamar o facilitator.
//
// O facilitator confere assinatura, destinatário, valor, janela de tempo, saldo e nonce, mas não
// sabe nada da cobrança. Aqui amarramos a autorização à cobrança: nonce = id, from = pagador da
// cobrança, to = payTo, value = amount. A assinatura é verificada de novo com o viem
// (lib/validate.js), de forma independente do facilitator, para o erro sair claro e cedo.
const { DOMAIN } = require("./invoice.js");
const { X402_VERSION, SCHEME } = require("./x402.js");
const { validateSignature } = require("./validate.js");

// O facilitator recusa validBefore < agora + 6 s; damos folga para o /verify e o /settle.
const MIN_REMAINING_SECONDS = 10;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const UINT_RE = /^[0-9]+$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

const MESSAGES = {
  invalid_payload: "PAYMENT-SIGNATURE sem os campos do x402 v2 (x402Version, accepted, payload.authorization, payload.signature)",
  accepted_mismatch: "os requisitos aceitos (accepted) não são os desta cobrança",
  invalid_authorization: "autorização EIP-3009 malformada",
  nonce_mismatch: "o nonce da autorização não é o id desta cobrança",
  payer_mismatch: "a autorização não é da carteira desta cobrança (from ≠ payer)",
  recipient_mismatch: "o destinatário da autorização não é o payTo da cobrança",
  value_mismatch: "o valor da autorização não é o valor da cobrança",
  valid_after_in_future: "a autorização ainda não vale (validAfter no futuro)",
  authorization_expired: "a autorização vence cedo demais (validBefore) para ser liquidada",
  invalid_signature: "a assinatura não é da carteira que paga (ou não é desta autorização)",
};

// Sem checksum: o relógio manda endereços em minúsculas (e isAddressEqual lança se o checksum
// misto estiver errado, o que viraria 500 em vez de 402).
function sameAddress(a, b) {
  return ADDRESS_RE.test(String(a)) && ADDRESS_RE.test(String(b)) && String(a).toLowerCase() === String(b).toLowerCase();
}

function acceptedMatches(accepted, invoice) {
  return (
    !!accepted &&
    typeof accepted === "object" &&
    accepted.scheme === SCHEME &&
    accepted.network === invoice.network &&
    sameAddress(accepted.asset, invoice.asset) &&
    sameAddress(accepted.payTo, invoice.payTo) &&
    String(accepted.amount) === invoice.amount &&
    !!accepted.extra &&
    accepted.extra.name === DOMAIN.name &&
    String(accepted.extra.version) === DOMAIN.version
  );
}

/**
 * @param {object} invoice a cobrança guardada
 * @param {object} paymentPayload o JSON decodificado do header PAYMENT-SIGNATURE
 * @param {number} nowSeconds
 * @returns {Promise<{ ok: boolean, error?: string, message?: string, checks: object, authorization?: object, signer?: string }>}
 *   checks: cada verificação com true/false (todas avaliadas, para o relógio mostrar);
 *   error: a primeira que falhou.
 */
async function checkPayment(invoice, paymentPayload, nowSeconds) {
  const checks = {};
  const p = paymentPayload || {};
  const auth = p.payload && p.payload.authorization;
  const signature = p.payload && p.payload.signature;

  checks.payloadShape =
    p.x402Version === X402_VERSION && !!p.accepted && !!auth && typeof auth === "object" && typeof signature === "string";
  if (!checks.payloadShape) return result(checks);

  checks.acceptedMatches = acceptedMatches(p.accepted, invoice);
  checks.authorizationFormat =
    ADDRESS_RE.test(String(auth.from)) &&
    ADDRESS_RE.test(String(auth.to)) &&
    UINT_RE.test(String(auth.value)) &&
    UINT_RE.test(String(auth.validAfter)) &&
    UINT_RE.test(String(auth.validBefore)) &&
    BYTES32_RE.test(String(auth.nonce)) &&
    SIGNATURE_RE.test(signature);
  if (!checks.authorizationFormat) return result(checks);

  checks.nonceMatchesInvoice = String(auth.nonce).toLowerCase() === invoice.id;
  checks.fromMatchesPayer = sameAddress(auth.from, invoice.payer);
  checks.toMatchesPayTo = sameAddress(auth.to, invoice.payTo);
  checks.valueMatches = BigInt(auth.value) === BigInt(invoice.amount);
  checks.validAfterOk = BigInt(auth.validAfter) <= BigInt(nowSeconds);
  checks.validBeforeOk = BigInt(auth.validBefore) >= BigInt(nowSeconds + MIN_REMAINING_SECONDS);

  let signer = null;
  try {
    const v = await validateSignature({ publicKey: auth.from, transaction: { message: auth }, signature }, nowSeconds);
    signer = v.recovered.address;
    checks.signatureValid = v.checks.signatureMatchesPublicKey && v.checks.fromMatchesSigner && v.checks.lowS;
  } catch (e) {
    checks.signatureValid = false;
  }

  return result(checks, auth, signer);
}

const ERROR_ORDER = [
  ["payloadShape", "invalid_payload"],
  ["acceptedMatches", "accepted_mismatch"],
  ["authorizationFormat", "invalid_authorization"],
  ["nonceMatchesInvoice", "nonce_mismatch"],
  ["fromMatchesPayer", "payer_mismatch"],
  ["toMatchesPayTo", "recipient_mismatch"],
  ["valueMatches", "value_mismatch"],
  ["validAfterOk", "valid_after_in_future"],
  ["validBeforeOk", "authorization_expired"],
  ["signatureValid", "invalid_signature"],
];

function result(checks, authorization, signer) {
  for (const [name, error] of ERROR_ORDER) {
    if (checks[name] === false) return { ok: false, error, message: MESSAGES[error], checks, authorization, signer };
  }
  return { ok: true, checks, authorization, signer };
}

module.exports = { MIN_REMAINING_SECONDS, MESSAGES, checkPayment };
