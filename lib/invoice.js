// Domínio e tipos EIP-712 do token de pagamento (TransferWithAuthorization, EIP-3009), usados por
// todo o servidor. Desde 2026-12-01: USDT próprio na Ethereum Sepolia (lib/token.js). Na Fase 2
// era o USDC da Base Sepolia (tag fase-2).
//
// buildInvoice() é da Fase 2 (corpo typedData pronto, sem x402): não é mais servido por nenhuma
// rota, mas continua aqui para as ferramentas de reprodução do E22. As cobranças x402 ficam em
// lib/invoices.js.
const crypto = require("node:crypto");
const { TOKEN } = require("./token.js");

// O mesmo domínio fixo no relógio (zepp-app/shared/config.js).
const DOMAIN = {
  name: TOKEN.name,
  version: TOKEN.version,
  chainId: TOKEN.chainId,
  verifyingContract: TOKEN.address,
};

const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function isAddress(value) {
  return typeof value === "string" && ADDRESS_RE.test(value);
}

function pickAddress(value, fallback) {
  return isAddress(value) ? value : fallback;
}

/**
 * @param {object} opts
 * @param {string} [opts.from]  endereço do pagador (carteira do relógio)
 * @param {string} [opts.payTo] endereço que recebe
 * @param {string} [opts.value] valor em unidades mínimas (6 casas), string decimal
 * @param {number} [opts.ttlSeconds] janela de validade a partir de agora
 */
function buildInvoice(opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const ttl = opts.ttlSeconds || 300;
  const nonce = "0x" + crypto.randomBytes(32).toString("hex");

  // Números como string decimal: o relógio não tem BigInt.
  const message = {
    from: pickAddress(opts.from, ZERO_ADDRESS),
    to: pickAddress(opts.payTo, ZERO_ADDRESS),
    value: String(opts.value || "10000"), // 0.01
    validAfter: "0",
    validBefore: String(now + ttl),
    nonce,
  };

  return {
    invoiceId: nonce.slice(2, 18),
    description: "Cobrança de teste (assinatura EIP-712, sem x402)",
    createdAt: new Date(now * 1000).toISOString(),
    display: { symbol: TOKEN.symbol, decimals: TOKEN.decimals, network: `eip155:${TOKEN.chainId}` },
    typedData: {
      domain: DOMAIN,
      types: TYPES,
      primaryType: "TransferWithAuthorization",
      message,
    },
  };
}

module.exports = { buildInvoice, isAddress, DOMAIN, TYPES };
