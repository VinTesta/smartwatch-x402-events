// Verificação independente da assinatura EIP-712 (TransferWithAuthorization) com o viem.
//
// Não usa o código do relógio: se o relógio errar o hash, a codificação ABI, o RFC 6979 ou o v, a
// verificação falha. O domínio e os tipos do hash são SEMPRE os do servidor (src/token/token.ts);
// um domínio diferente na requisição é reportado e torna a assinatura inválida.
import { getAddress, hashTypedData, isAddressEqual, recoverPublicKey } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import { DOMAIN, PRIMARY_TYPE, TYPES } from "../token/token";

// Ordem do grupo secp256k1 (n) e n/2, para conferir "s baixo" (EIP-2).
const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const HALF_N = SECP256K1_N / 2n;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const UINT_RE = /^[0-9]+$/;

export class SignatureInputError extends Error {}

function fail(msg: string): never {
  throw new SignatureInputError(msg);
}

type Expected = { kind: "address"; address: `0x${string}` } | { kind: "uncompressed" | "compressed"; publicKey: `0x${string}` };

/** Endereço (0x + 40 hex), chave não comprimida (0x04 + 128 hex, ou 128 hex) ou comprimida (0x02/0x03 + 64 hex). */
function parsePublicKey(input: unknown): Expected {
  const raw = String(input || "").trim();
  if (ADDRESS_RE.test(raw)) return { kind: "address", address: getAddress(raw.toLowerCase()) };
  const hex = raw.replace(/^0x/, "").toLowerCase();
  if (/^04[0-9a-f]{128}$/.test(hex)) return { kind: "uncompressed", publicKey: `0x${hex}` };
  if (/^[0-9a-f]{128}$/.test(hex)) return { kind: "uncompressed", publicKey: `0x04${hex}` };
  if (/^0[23][0-9a-f]{64}$/.test(hex)) return { kind: "compressed", publicKey: `0x${hex}` };
  fail('"publicKey" inválido: esperado endereço (0x + 40 hex) ou chave pública secp256k1 (comprimida 0x02/0x03 + 64 hex, ou não comprimida 0x04 + 128 hex)');
}

function compress(uncompressed: string): string {
  const hex = uncompressed.replace(/^0x04/, "");
  const yIsOdd = parseInt(hex.slice(-1), 16) % 2 === 1;
  return "0x" + (yIsOdd ? "03" : "02") + hex.slice(0, 64);
}

/** "0x" + 130 hex (r‖s‖v) ou { r, s, v } (v = 27/28 ou 0/1). */
function parseSignature(input: unknown): { r: string; s: string; v: number } {
  if (typeof input === "string") {
    const hex = input.trim();
    if (!/^0x[0-9a-fA-F]{130}$/.test(hex)) fail('"signature" inválida: esperado 0x + 130 hex (r‖s‖v)');
    return { r: "0x" + hex.slice(2, 66), s: "0x" + hex.slice(66, 130), v: parseInt(hex.slice(130), 16) };
  }
  if (input && typeof input === "object") {
    const o = input as Record<string, unknown>;
    const r = String(o.r || "");
    const s = String(o.s || "");
    if (!BYTES32_RE.test(r) || !BYTES32_RE.test(s)) fail('"signature.r" e "signature.s" devem ser 0x + 64 hex');
    return { r, s, v: Number(o.v) };
  }
  fail('"signature" ausente');
}

/** A transação pode vir como a cobrança inteira ({ typedData }), o typedData ou só a message. */
function parseTransaction(input: unknown) {
  if (!input || typeof input !== "object") fail('"transaction" ausente');
  const i = input as Record<string, any>;
  const td = i.typedData || i;
  const message = td.message || td;
  const domain = td.domain || null;
  const primaryType = td.primaryType || PRIMARY_TYPE;
  if (primaryType !== PRIMARY_TYPE) fail(`primaryType "${primaryType}" não suportado (esperado ${PRIMARY_TYPE})`);
  for (const f of ["from", "to"]) if (!ADDRESS_RE.test(String(message[f]))) fail(`message.${f} inválido`);
  for (const f of ["value", "validAfter", "validBefore"]) {
    if (!UINT_RE.test(String(message[f]))) fail(`message.${f} inválido: esperado inteiro decimal`);
  }
  if (!BYTES32_RE.test(String(message.nonce))) fail("message.nonce inválido: esperado 0x + 64 hex");
  return {
    domain,
    message: {
      from: String(message.from).toLowerCase() as `0x${string}`,
      to: String(message.to).toLowerCase() as `0x${string}`,
      value: BigInt(message.value),
      validAfter: BigInt(message.validAfter),
      validBefore: BigInt(message.validBefore),
      nonce: message.nonce as `0x${string}`,
    },
  };
}

function domainMatches(domain: any): boolean {
  if (!domain) return true; // sem domínio na requisição: usa o do servidor
  return (
    String(domain.name) === DOMAIN.name &&
    String(domain.version) === DOMAIN.version &&
    String(domain.chainId) === String(DOMAIN.chainId) &&
    String(domain.verifyingContract).toLowerCase() === DOMAIN.verifyingContract.toLowerCase()
  );
}

export interface SignatureValidation {
  ok: true;
  valid: boolean;
  checks: { signatureMatchesPublicKey: boolean; fromMatchesSigner: boolean; domainMatches: boolean; lowS: boolean };
  timeWindow: { now: number; validAfter: string; validBefore: string; ok: boolean };
  digest: string;
  recovered: { address: string; publicKey: string };
  expected: { format: string; address: string | null };
}

/** Corpo de POST /validate (Fase 2) e base da conferência local do pagamento. */
export async function validateSignature(body: any, nowSeconds = Math.floor(Date.now() / 1000)): Promise<SignatureValidation> {
  if (!body || typeof body !== "object") fail("corpo JSON ausente");
  const expected = parsePublicKey(body.publicKey);
  const tx = parseTransaction(body.transaction);
  const sig = parseSignature(body.signature);
  if (![27, 28, 0, 1].includes(sig.v)) fail('"signature.v" inválido: esperado 27/28 (ou 0/1)');
  const v = sig.v < 27 ? sig.v + 27 : sig.v;
  const signatureHex = (sig.r + sig.s.slice(2) + v.toString(16)) as `0x${string}`;

  const digest = hashTypedData({ domain: DOMAIN, types: TYPES, primaryType: PRIMARY_TYPE, message: tx.message });

  let recoveredPublicKey: `0x${string}`;
  try {
    recoveredPublicKey = await recoverPublicKey({ hash: digest, signature: signatureHex });
  } catch (e: any) {
    fail("não foi possível recuperar a chave da assinatura: " + (e.shortMessage || e.message));
  }
  const recoveredAddress = publicKeyToAddress(recoveredPublicKey);

  let signatureMatchesPublicKey: boolean;
  let expectedAddress: string | null = null;
  if (expected.kind === "address") {
    expectedAddress = expected.address;
    signatureMatchesPublicKey = isAddressEqual(recoveredAddress, expected.address);
  } else if (expected.kind === "uncompressed") {
    expectedAddress = publicKeyToAddress(expected.publicKey);
    signatureMatchesPublicKey = recoveredPublicKey.toLowerCase() === expected.publicKey;
  } else {
    signatureMatchesPublicKey = compress(recoveredPublicKey) === expected.publicKey;
    if (signatureMatchesPublicKey) expectedAddress = recoveredAddress;
  }

  const checks = {
    signatureMatchesPublicKey, // a assinatura foi feita pela chave informada?
    fromMatchesSigner: isAddressEqual(recoveredAddress, getAddress(tx.message.from)), // EIP-3009: signatário == from
    domainMatches: domainMatches(tx.domain), // domínio da requisição (se veio) igual ao fixo do servidor
    lowS: BigInt(sig.s) <= HALF_N, // EIP-2: o ECDSA do OpenZeppelin (USDT) recusa s alto
  };
  const now = BigInt(nowSeconds);
  return {
    ok: true,
    valid: Object.values(checks).every(Boolean),
    checks,
    timeWindow: {
      now: Number(now),
      validAfter: tx.message.validAfter.toString(),
      validBefore: tx.message.validBefore.toString(),
      // Informativo: não entra em "valid" (permite validar assinaturas antigas de teste).
      ok: now > tx.message.validAfter && now < tx.message.validBefore,
    },
    digest,
    recovered: { address: recoveredAddress, publicKey: recoveredPublicKey },
    expected: { format: expected.kind, address: expectedAddress },
  };
}
