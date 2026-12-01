// Protocolo x402 v2, esquema "exact" em EVM (EIP-3009), só o que este servidor usa.
// Formatos conferidos contra @x402/core e @x402/evm 2.32.0 (2026-12-01):
//   PAYMENT-REQUIRED   (resposta 402)  base64(JSON { x402Version, error?, resource, accepts: [requisitos] })
//   PAYMENT-SIGNATURE  (requisição)    base64(JSON { x402Version, resource?, accepted, payload: { authorization, signature } })
//   PAYMENT-RESPONSE   (resposta 200)  base64(JSON { success, transaction, network, payer })
const { DOMAIN } = require("./invoice.js");

const X402_VERSION = 2;
const SCHEME = "exact";
const NETWORK = `eip155:${DOMAIN.chainId}`; // CAIP-2 da Base Sepolia

const HEADERS = {
  paymentSignature: "PAYMENT-SIGNATURE",
  paymentRequired: "PAYMENT-REQUIRED",
  paymentResponse: "PAYMENT-RESPONSE",
};

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function encodeHeader(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

/** base64(JSON) -> objeto. Lança Error com mensagem legível se não for base64 de um objeto JSON. */
function decodeHeader(value) {
  const s = String(value || "").trim();
  if (!s) throw new Error("header vazio");
  if (s.length % 4 !== 0 || !BASE64_RE.test(s)) throw new Error("header não é base64");
  let obj;
  try {
    obj = JSON.parse(Buffer.from(s, "base64").toString("utf8"));
  } catch (e) {
    throw new Error("header não decodifica para JSON");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("header não decodifica para um objeto JSON");
  return obj;
}

/** Requisitos de pagamento (PaymentRequirements v2) de uma cobrança. */
function paymentRequirements(invoice) {
  return {
    scheme: SCHEME,
    network: invoice.network,
    asset: invoice.asset,
    amount: invoice.amount,
    payTo: invoice.payTo,
    maxTimeoutSeconds: invoice.maxTimeoutSeconds,
    // Domínio EIP-712 do token (name/version); chainId vem da rede e verifyingContract do asset.
    extra: { name: DOMAIN.name, version: DOMAIN.version },
  };
}

/** Corpo do 402 (PaymentRequired v2). */
function paymentRequired(invoice, resourceUrl, error) {
  const body = {
    x402Version: X402_VERSION,
    resource: { url: resourceUrl, description: invoice.description, mimeType: "application/json" },
    accepts: [paymentRequirements(invoice)],
  };
  if (error) body.error = error;
  return body;
}

module.exports = {
  X402_VERSION,
  SCHEME,
  NETWORK,
  HEADERS,
  encodeHeader,
  decodeHeader,
  paymentRequirements,
  paymentRequired,
};
