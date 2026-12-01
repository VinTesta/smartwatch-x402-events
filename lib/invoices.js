// Cobranças (invoices) x402: criação, id e visão pública.
//
// O id da cobrança é um bytes32 e é usado como NONCE da autorização EIP-3009 que paga a cobrança.
// O contrato do token (EIP-3009) marca o nonce como usado (authorizationState), então cada cobrança é paga no
// máximo uma vez, com garantia on-chain. O id é o keccak256 do conteúdo + um salt aleatório,
// e o salt fica guardado: qualquer um pode recalcular o id a partir dos campos.
const crypto = require("node:crypto");
const { encodeAbiParameters, keccak256, getAddress, isAddress: isAddressStrict } = require("viem");
const { DOMAIN, isAddress } = require("./invoice.js");
const { TOKEN } = require("./token.js");
const { NETWORK, paymentRequirements } = require("./x402.js");

const ID_RE = /^0x[0-9a-f]{64}$/;
const UINT_RE = /^[0-9]+$/;
const UINT256_MAX = (1n << 256n) - 1n;

const STATUSES = ["pending", "settling", "paid", "expired", "failed"];
const MAX_DESCRIPTION = 140;
const TTL_MIN = 60;
const TTL_MAX = 30 * 24 * 3600;
const DEFAULT_TTL = 24 * 3600;
// Uma liquidação travada há mais que isso volta a aparecer como pendente (a trava já expirou).
const SETTLING_STALE_SECONDS = 120;

const DISPLAY = { symbol: TOKEN.symbol, decimals: TOKEN.decimals };

class InvoiceInputError extends Error {}

function fail(msg) {
  throw new InvoiceInputError(msg);
}

function isChecksumValid(address) {
  return isAddressStrict(address, { strict: true });
}

function parseAmount(value) {
  let s;
  if (typeof value === "number" && Number.isSafeInteger(value)) s = String(value);
  else if (typeof value === "string" && UINT_RE.test(value.trim())) s = value.trim();
  else fail('"amount" inválido: esperado inteiro em unidades mínimas (o token tem 6 casas), ex.: "10000" = 0,01');
  const n = BigInt(s);
  if (n <= 0n || n > UINT256_MAX) fail('"amount" fora do intervalo (1 .. 2^256-1)');
  return n.toString();
}

/**
 * Valida o corpo de POST /invoice.
 * @param {object} body { payer, payTo?, amount, description?, ttlSeconds? }
 * @param {{ payTo?: string, ttlSeconds?: number }} defaults
 */
function parseCreateInput(body, defaults = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("corpo JSON ausente");

  if (!isAddress(body.payer)) fail('"payer" inválido: esperado endereço 0x + 40 hex (a carteira que vai pagar)');
  const payToRaw = body.payTo !== undefined ? body.payTo : defaults.payTo;
  if (!isAddress(payToRaw)) fail('"payTo" ausente ou inválido: informe no corpo ou configure PAY_TO no servidor');
  // Maiúsculas e minúsculas misturadas = checksum EIP-55; checksum errado é quase sempre erro de
  // digitação, e um payTo errado manda o dinheiro para outro lugar.
  for (const [name, value] of [["payer", body.payer], ["payTo", payToRaw]]) {
    if (/[a-f]/.test(value.slice(2)) && /[A-F]/.test(value.slice(2)) && !isChecksumValid(value)) {
      fail(`"${name}" com checksum EIP-55 inválido (confira o endereço ou envie tudo em minúsculas)`);
    }
  }

  let description = "";
  if (body.description !== undefined) {
    if (typeof body.description !== "string") fail('"description" deve ser texto');
    // Sem caracteres de controle: o texto vai para a tela do relógio e para a notificação.
    description = body.description.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (description.length > MAX_DESCRIPTION) fail(`"description" com mais de ${MAX_DESCRIPTION} caracteres`);
  }

  let ttlSeconds = defaults.ttlSeconds || DEFAULT_TTL;
  if (body.ttlSeconds !== undefined) {
    ttlSeconds = body.ttlSeconds;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < TTL_MIN || ttlSeconds > TTL_MAX) {
      fail(`"ttlSeconds" fora do intervalo (${TTL_MIN} .. ${TTL_MAX})`);
    }
  }

  return {
    payer: getAddress(body.payer.toLowerCase()),
    payTo: getAddress(payToRaw.toLowerCase()),
    amount: parseAmount(body.amount),
    description,
    ttlSeconds,
  };
}

/** id = keccak256(abi.encode(payer, payTo, asset, amount, chainId, createdAt, salt)). */
function invoiceId({ payer, payTo, asset, amount, chainId, createdAt, salt }) {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "bytes32" },
      ],
      [payer, payTo, asset, BigInt(amount), BigInt(chainId), BigInt(createdAt), salt]
    )
  ).toLowerCase();
}

/**
 * @param {ReturnType<typeof parseCreateInput>} input
 * @param {{ nowMs?: number, salt?: string, maxTimeoutSeconds: number }} opts
 */
function createInvoice(input, opts) {
  const nowMs = opts.nowMs === undefined ? Date.now() : opts.nowMs;
  const createdAt = Math.floor(nowMs / 1000);
  const salt = opts.salt || "0x" + crypto.randomBytes(32).toString("hex");
  const asset = getAddress(DOMAIN.verifyingContract);
  const id = invoiceId({ ...input, asset, chainId: DOMAIN.chainId, createdAt, salt });
  return {
    id,
    status: "pending",
    payer: input.payer,
    payTo: input.payTo,
    amount: input.amount,
    asset,
    network: NETWORK,
    description: input.description,
    createdAt: new Date(createdAt * 1000).toISOString(),
    expiresAt: new Date((createdAt + input.ttlSeconds) * 1000).toISOString(),
    maxTimeoutSeconds: opts.maxTimeoutSeconds,
    salt,
    payment: null,
  };
}

/** Status considerando o relógio: pendente vencida = expired; liquidação travada há muito = pending. */
function effectiveStatus(invoice, nowMs = Date.now()) {
  if (invoice.status === "settling") {
    const since = Date.parse(invoice.settlingSince || 0);
    if (!since || nowMs - since > SETTLING_STALE_SECONDS * 1000) return isExpired(invoice, nowMs) ? "expired" : "pending";
    return "settling";
  }
  if (invoice.status === "pending" && isExpired(invoice, nowMs)) return "expired";
  return invoice.status;
}

function isExpired(invoice, nowMs) {
  return nowMs > Date.parse(invoice.expiresAt);
}

/** O que as rotas devolvem: a cobrança + status efetivo + requisitos x402 prontos para assinar. */
function publicInvoice(invoice, nowMs = Date.now()) {
  const out = { ...invoice, status: effectiveStatus(invoice, nowMs), display: DISPLAY };
  delete out.settlingSince;
  out.paymentRequirements = paymentRequirements(invoice);
  return out;
}

/** "10000" com 6 casas -> "0.01". */
function formatUnits(value, decimals = DISPLAY.decimals) {
  const s = BigInt(value).toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

module.exports = {
  ID_RE,
  STATUSES,
  DISPLAY,
  SETTLING_STALE_SECONDS,
  InvoiceInputError,
  parseCreateInput,
  invoiceId,
  createInvoice,
  effectiveStatus,
  publicInvoice,
  formatUnits,
};
