// Gera o valor do header PAYMENT-SIGNATURE para pagar uma cobrança com curl.
//
// Faz o que o relógio faz: pede o 402 da cobrança (POST sem header), lê os requisitos do
// PAYMENT-REQUIRED, monta a autorização EIP-3009 (nonce = id, validAfter 0, validBefore = agora +
// maxTimeoutSeconds) e assina com o viem. Imprime SÓ o base64 no stdout (diagnóstico vai no stderr).
//
//   PAYER_PRIVATE_KEY=0x... node tools/sign-payment.mjs <url-base> <id-da-cobrança>
//
// A assinatura vale por maxTimeoutSeconds (120 s): envie o curl logo depois.
import { privateKeyToAccount } from "viem/accounts";

const [base, id] = process.argv.slice(2);
if (!base || !/^0x[0-9a-fA-F]{64}$/.test(String(id)) || !process.env.PAYER_PRIVATE_KEY) {
  console.error("uso: PAYER_PRIVATE_KEY=0x... node tools/sign-payment.mjs <url-base> <id-da-cobrança>");
  process.exit(2);
}
const account = privateKeyToAccount(process.env.PAYER_PRIVATE_KEY);
const url = `${base.replace(/\/+$/, "")}/invoice/${id}/payment`;

const res = await fetch(url, { method: "POST" });
const header = res.headers.get("payment-required");
if (res.status !== 402 || !header) {
  console.error(`esperado 402 com PAYMENT-REQUIRED, veio HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}
const requirements = JSON.parse(Buffer.from(header, "base64").toString("utf8")).accepts[0];
console.error("requisitos:", JSON.stringify(requirements));

const authorization = {
  from: account.address,
  to: requirements.payTo,
  value: requirements.amount,
  validAfter: "0",
  validBefore: String(Math.floor(Date.now() / 1000) + requirements.maxTimeoutSeconds),
  nonce: id.toLowerCase(),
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
console.error(`autorização de ${account.address}, válida até ${new Date(Number(authorization.validBefore) * 1000).toISOString()}`);

const payload = { x402Version: 2, accepted: requirements, payload: { authorization, signature } };
process.stdout.write(Buffer.from(JSON.stringify(payload)).toString("base64") + "\n");
