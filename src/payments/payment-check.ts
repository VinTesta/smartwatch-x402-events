// Conferência local de um pagamento x402 contra a cobrança, ANTES de chamar o facilitator.
//
// O facilitator confere assinatura, destinatário, valor, janela de tempo, saldo e nonce, mas não
// sabe nada da cobrança. Aqui a autorização é amarrada à cobrança: nonce = id, from = pagador,
// to = payTo, value = amount. A assinatura é verificada de novo com o viem, de forma independente
// do facilitator, para o erro sair claro e cedo.
import { DOMAIN, sameAddress } from "../token/token";
import { Authorization, SCHEME, X402_VERSION } from "../x402/x402";
import type { Invoice } from "../invoices/invoice.model";
import { validateSignature } from "./signature";

// O facilitator recusa validBefore < agora + 6 s; damos folga para o /verify e o /settle.
export const MIN_REMAINING_SECONDS = 10;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const UINT_RE = /^[0-9]+$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

export const MESSAGES: Record<string, string> = {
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

const ERROR_ORDER: [string, string][] = [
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

export interface PaymentCheck {
  ok: boolean;
  error?: string;
  message?: string;
  checks: Record<string, boolean>;
  authorization?: Authorization;
  signer?: string | null;
}

function acceptedMatches(accepted: any, invoice: Invoice): boolean {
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

function result(checks: Record<string, boolean>, authorization?: Authorization, signer?: string | null): PaymentCheck {
  for (const [name, error] of ERROR_ORDER) {
    if (checks[name] === false) return { ok: false, error, message: MESSAGES[error], checks, authorization, signer };
  }
  return { ok: true, checks, authorization, signer };
}

/**
 * checks: cada verificação com true/false (todas avaliadas, para o relógio mostrar);
 * error: a primeira que falhou.
 */
export async function checkPayment(invoice: Invoice, paymentPayload: any, nowSeconds: number): Promise<PaymentCheck> {
  const checks: Record<string, boolean> = {};
  const p = paymentPayload || {};
  const auth = p.payload && p.payload.authorization;
  const signature = p.payload && p.payload.signature;

  checks.payloadShape = p.x402Version === X402_VERSION && !!p.accepted && !!auth && typeof auth === "object" && typeof signature === "string";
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

  let signer: string | null = null;
  try {
    const v = await validateSignature({ publicKey: auth.from, transaction: { message: auth }, signature }, nowSeconds);
    signer = v.recovered.address;
    checks.signatureValid = v.checks.signatureMatchesPublicKey && v.checks.fromMatchesSigner && v.checks.lowS;
  } catch {
    checks.signatureValid = false;
  }
  return result(checks, auth as Authorization, signer);
}
