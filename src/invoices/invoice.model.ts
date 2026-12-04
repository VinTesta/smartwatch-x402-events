// Cobrança (invoice) x402: modelo, validação da entrada, id e visão pública. Funções puras.
//
// O id da cobrança é um bytes32 e é usado como NONCE da autorização EIP-3009 que paga a cobrança.
// O contrato do token marca o nonce como usado (authorizationState), então cada cobrança é paga no
// máximo uma vez, com garantia on-chain. O id é o keccak256 do conteúdo + um salt aleatório, e o
// salt fica guardado: qualquer um pode recalcular o id a partir dos campos.
import { randomBytes } from "node:crypto";
import { encodeAbiParameters, getAddress, isAddress as isAddressStrict, keccak256 } from "viem";
import { DOMAIN, TOKEN, isAddress } from "../token/token";
import { NETWORK, PaymentRequirements, paymentRequirements } from "../x402/x402";

export const ID_RE = /^0x[0-9a-f]{64}$/;
export const STATUSES = ["pending", "settling", "paid", "expired", "failed"] as const;
export type InvoiceStatus = (typeof STATUSES)[number];
export const DISPLAY = { symbol: TOKEN.symbol, decimals: TOKEN.decimals };
// Uma liquidação travada há mais que isso volta a aparecer como pendente (a trava já expirou).
export const SETTLING_STALE_SECONDS = 120;

const UINT_RE = /^[0-9]+$/;
const UINT256_MAX = (1n << 256n) - 1n;
const MAX_DESCRIPTION = 140;
const TTL_MIN = 60;
const TTL_MAX = 30 * 24 * 3600;
const DEFAULT_TTL = 24 * 3600;

export interface InvoicePayment {
  transaction: string | null;
  network?: string;
  payer?: string;
  via?: "facilitator" | "onchain";
  settledAt?: string;
  validAfter?: string;
  validBefore?: string;
  reason?: string;
}

export interface Invoice {
  id: string;
  status: InvoiceStatus;
  payer: string;
  payTo: string;
  amount: string;
  asset: string;
  network: string;
  description: string;
  createdAt: string;
  expiresAt: string;
  maxTimeoutSeconds: number;
  salt: string;
  payment: InvoicePayment | null;
  settlingSince?: string;
}

export type PublicInvoice = Omit<Invoice, "settlingSince"> & {
  display: typeof DISPLAY;
  paymentRequirements: PaymentRequirements;
};

export interface CreateInvoiceInput {
  payer: string;
  payTo: string;
  amount: string;
  description: string;
  ttlSeconds: number;
}

export class InvoiceInputError extends Error {}

function fail(msg: string): never {
  throw new InvoiceInputError(msg);
}

function parseAmount(value: unknown): string {
  let s = "";
  if (typeof value === "number" && Number.isSafeInteger(value)) s = String(value);
  else if (typeof value === "string" && UINT_RE.test(value.trim())) s = value.trim();
  else fail('"amount" inválido: esperado inteiro em unidades mínimas (o token tem 6 casas), ex.: "10000" = 0,01');
  const n = BigInt(s);
  if (n <= 0n || n > UINT256_MAX) fail('"amount" fora do intervalo (1 .. 2^256-1)');
  return n.toString();
}

/** Valida o corpo de POST /invoice. */
export function parseCreateInput(body: unknown, defaults: { payTo?: string; ttlSeconds?: number } = {}): CreateInvoiceInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("corpo JSON ausente");
  const b = body as Record<string, unknown>;

  if (!isAddress(b.payer)) fail('"payer" inválido: esperado endereço 0x + 40 hex (a carteira que vai pagar)');
  const payToRaw = b.payTo !== undefined ? b.payTo : defaults.payTo;
  if (!isAddress(payToRaw)) fail('"payTo" ausente ou inválido: informe no corpo ou configure PAY_TO no servidor');
  // Maiúsculas e minúsculas misturadas = checksum EIP-55; checksum errado é quase sempre erro de
  // digitação, e um payTo errado manda o dinheiro para outro lugar.
  for (const [name, value] of [["payer", b.payer], ["payTo", payToRaw]] as const) {
    const hex = (value as string).slice(2);
    if (/[a-f]/.test(hex) && /[A-F]/.test(hex) && !isAddressStrict(value as string, { strict: true })) {
      fail(`"${name}" com checksum EIP-55 inválido (confira o endereço ou envie tudo em minúsculas)`);
    }
  }

  let description = "";
  if (b.description !== undefined) {
    if (typeof b.description !== "string") fail('"description" deve ser texto');
    // Sem caracteres de controle: o texto vai para a tela do relógio e para a notificação.
    description = b.description.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (description.length > MAX_DESCRIPTION) fail(`"description" com mais de ${MAX_DESCRIPTION} caracteres`);
  }

  let ttlSeconds = defaults.ttlSeconds || DEFAULT_TTL;
  if (b.ttlSeconds !== undefined) {
    if (!Number.isInteger(b.ttlSeconds) || (b.ttlSeconds as number) < TTL_MIN || (b.ttlSeconds as number) > TTL_MAX) {
      fail(`"ttlSeconds" fora do intervalo (${TTL_MIN} .. ${TTL_MAX})`);
    }
    ttlSeconds = b.ttlSeconds as number;
  }

  return {
    payer: getAddress((b.payer as string).toLowerCase()),
    payTo: getAddress((payToRaw as string).toLowerCase()),
    amount: parseAmount(b.amount),
    description,
    ttlSeconds,
  };
}

/** id = keccak256(abi.encode(payer, payTo, asset, amount, chainId, createdAt, salt)). */
export function invoiceId(f: { payer: string; payTo: string; asset: string; amount: string; chainId: number; createdAt: number; salt: string }): string {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }],
      [f.payer as `0x${string}`, f.payTo as `0x${string}`, f.asset as `0x${string}`, BigInt(f.amount), BigInt(f.chainId), BigInt(f.createdAt), f.salt as `0x${string}`]
    )
  ).toLowerCase();
}

export function createInvoice(input: CreateInvoiceInput, opts: { nowMs: number; maxTimeoutSeconds: number; salt?: string }): Invoice {
  const createdAt = Math.floor(opts.nowMs / 1000);
  const salt = opts.salt || "0x" + randomBytes(32).toString("hex");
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

function isExpired(invoice: Invoice, nowMs: number): boolean {
  return nowMs > Date.parse(invoice.expiresAt);
}

/** Status considerando o relógio: pendente vencida = expired; liquidação travada há muito = pending. */
export function effectiveStatus(invoice: Invoice, nowMs: number): InvoiceStatus {
  if (invoice.status === "settling") {
    const since = Date.parse(invoice.settlingSince || "");
    if (!since || nowMs - since > SETTLING_STALE_SECONDS * 1000) return isExpired(invoice, nowMs) ? "expired" : "pending";
    return "settling";
  }
  if (invoice.status === "pending" && isExpired(invoice, nowMs)) return "expired";
  return invoice.status;
}

/** O que as rotas devolvem: a cobrança + status efetivo + requisitos x402 prontos para assinar. */
export function publicInvoice(invoice: Invoice, nowMs: number): PublicInvoice {
  const { settlingSince: _hidden, ...rest } = invoice;
  return { ...rest, status: effectiveStatus(invoice, nowMs), display: DISPLAY, paymentRequirements: paymentRequirements(invoice) };
}

/** "10000" com 6 casas -> "0.01". */
export function formatUnits(value: string, decimals: number = DISPLAY.decimals): string {
  const s = BigInt(value).toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}
