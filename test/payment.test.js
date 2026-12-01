// POST /invoice/{id}/payment: 402 do x402 v2, conferência local, facilitator oficial (local),
// liquidação, idempotência e reconciliação on-chain.
const test = require("node:test");
const assert = require("node:assert/strict");
const { decodePaymentRequiredHeader, decodePaymentResponseHeader } = require("@x402/core/http");
const { PaymentRequiredV2Schema, PaymentPayloadV2Schema } = require("@x402/core/schemas");
const { startTestServer, newWallet, createInvoiceVia, buildPayment, pay } = require("./helpers.js");

async function setup(t, opts) {
  const srv = await startTestServer(opts);
  t.after(srv.close);
  const wallet = newWallet();
  const payTo = newWallet().account.address;
  const newInvoice = async (extra = {}) =>
    (await createInvoiceVia(srv.base, { payer: wallet.account.address, payTo, amount: "10000", description: "Café", ...extra }))
      .body.invoice;
  return { srv, wallet, payTo, newInvoice };
}

test("sem PAYMENT-SIGNATURE: 402 com PAYMENT-REQUIRED no formato oficial", async (t) => {
  const { srv, newInvoice } = await setup(t);
  const inv = await newInvoice();
  const { res, body } = await pay(srv.base, inv.id);
  assert.equal(res.status, 402);
  const header = decodePaymentRequiredHeader(res.headers.get("payment-required"));
  assert.ok(PaymentRequiredV2Schema.safeParse(header).success, "PaymentRequired v2 válido");
  assert.deepEqual(header.accepts, [inv.paymentRequirements]);
  assert.equal(header.resource.url, `${srv.base}/invoice/${inv.id}/payment`);
  assert.equal(body.error, "payment_required");
  assert.equal(srv.facilitator.calls.verify, 0);
});

test("pagamento válido: 200 + PAYMENT-RESPONSE; segunda tentativa 409", async (t) => {
  const { srv, wallet, newInvoice } = await setup(t);
  const inv = await newInvoice();
  const payload = await buildPayment(wallet.account, inv);
  assert.ok(PaymentPayloadV2Schema.safeParse(payload).success, "PaymentPayload v2 válido");

  const { res, body } = await pay(srv.base, inv.id, payload);
  assert.equal(res.status, 200, JSON.stringify(body));
  const receipt = decodePaymentResponseHeader(res.headers.get("payment-response"));
  assert.equal(receipt.success, true);
  assert.match(receipt.transaction, /^0x[0-9a-f]{64}$/);
  assert.equal(receipt.transaction, body.transaction);
  assert.equal(body.invoice.status, "paid");
  assert.equal(body.invoice.payment.via, "facilitator");
  assert.equal(srv.facilitator.calls.settle, 1);
  // A transferência (falsa) foi para o payTo certo, com o valor certo.
  const tx = srv.fakeUsdc.txs.get(receipt.transaction);
  assert.equal(tx.to.toLowerCase(), inv.payTo.toLowerCase());
  assert.equal(tx.value, 10000n);

  const again = await pay(srv.base, inv.id, payload);
  assert.equal(again.res.status, 409);
  assert.equal(again.body.error, "already_paid");

  const listed = await (await fetch(`${srv.base}/invoice?payer=${wallet.account.address}`)).json();
  assert.equal(listed.invoices[0].status, "paid");
});

test("caminho com barra no fim e endereços em minúsculas (como o relógio manda)", async (t) => {
  const { srv, wallet, newInvoice } = await setup(t);
  const inv = await newInvoice();
  const payload = await buildPayment(wallet.account, inv, {
    tamper: (a) => {
      a.from = a.from.toLowerCase();
      a.to = a.to.toLowerCase();
    },
    after: (p) => {
      p.accepted.payTo = p.accepted.payTo.toLowerCase();
    },
  });
  const { res, body } = await pay(srv.base, inv.id, payload, { path: `/invoice/${inv.id.toUpperCase().replace("0X", "0x")}/payment/` });
  assert.equal(res.status, 200, JSON.stringify(body));
});

test("divergências: 402 com o motivo, sem chamar o facilitator", async (t) => {
  const { srv, wallet, payTo, newInvoice } = await setup(t);
  const nowSec = Math.floor(Date.now() / 1000);
  const intruder = newWallet().account;
  const otherInvoice = await newInvoice({ amount: "1" });

  const cases = [
    ["recipient_mismatch", { tamper: (a) => (a.to = intruder.address) }],
    ["value_mismatch", { tamper: (a) => (a.value = "1") }],
    ["nonce_mismatch", { tamper: (a) => (a.nonce = otherInvoice.id) }],
    ["valid_after_in_future", { tamper: (a) => (a.validAfter = String(nowSec + 600)) }],
    ["authorization_expired", { tamper: (a) => (a.validBefore = String(nowSec + 5)) }],
    ["accepted_mismatch", { after: (p) => (p.accepted.network = "eip155:8453") }],
    ["accepted_mismatch", { after: (p) => (p.accepted.extra = { name: "USD Coin", version: "2" }) }],
    ["invalid_payload", { after: (p) => (p.x402Version = 1) }],
    ["invalid_authorization", { after: (p) => (p.payload.signature = "0x1234") }],
    // assinatura de outra mensagem (valor trocado depois de assinar)
    ["value_mismatch", { after: (p) => (p.payload.authorization.value = "1") }],
    ["invalid_signature", { after: (p) => (p.payload.authorization.validBefore = String(nowSec + 3600)) }],
  ];
  for (const [error, opts] of cases) {
    const inv = await newInvoice();
    const payload = await buildPayment(wallet.account, inv, opts);
    const { res, body } = await pay(srv.base, inv.id, payload);
    assert.equal(res.status, 402, error);
    assert.equal(body.error, error, JSON.stringify(body.checks));
    assert.ok(res.headers.get("payment-required"));
  }

  // Assinado por outra carteira (from = intruso).
  const inv = await newInvoice();
  const { body } = await pay(srv.base, inv.id, await buildPayment(intruder, inv));
  assert.equal(body.error, "payer_mismatch");

  // from = pagador, mas assinado pelo intruso.
  const inv2 = await newInvoice();
  const forged = await buildPayment(intruder, inv2, { tamper: (a) => (a.from = wallet.account.address) });
  assert.equal((await pay(srv.base, inv2.id, forged)).body.error, "invalid_signature");

  // s alto (EIP-2): mesma assinatura com s' = n - s e v trocado.
  const inv3 = await newInvoice();
  const good = await buildPayment(wallet.account, inv3);
  const sig = good.payload.signature;
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const highS = (n - BigInt("0x" + sig.slice(66, 130))).toString(16).padStart(64, "0");
  const v = parseInt(sig.slice(130), 16) === 27 ? "1c" : "1b";
  good.payload.signature = sig.slice(0, 66) + highS + v;
  assert.equal((await pay(srv.base, inv3.id, good)).body.error, "invalid_signature");

  // header que não é base64 de JSON
  assert.equal((await pay(srv.base, inv3.id, "não é base64")).body.error, "invalid_payment_header");

  assert.equal(srv.facilitator.calls.verify, 0);
  assert.equal(payTo.length, 42);
});

test("estados: 404, 400, 410 e 405", async (t) => {
  let nowMs = Date.now();
  const { srv, wallet, newInvoice } = await setup(t, { now: () => nowMs });
  assert.equal((await pay(srv.base, "0x" + "ab".repeat(32))).res.status, 404);
  assert.equal((await pay(srv.base, "0x1234")).res.status, 400);

  const inv = await newInvoice({ ttlSeconds: 60 });
  const payload = await buildPayment(wallet.account, inv, { nowSec: Math.floor(nowMs / 1000) + 3600 });
  nowMs += 61 * 1000;
  const { res, body } = await pay(srv.base, inv.id, payload);
  assert.equal(res.status, 410);
  assert.equal(body.error, "invoice_expired");

  const get = await fetch(`${srv.base}/invoice/${inv.id}/payment`);
  assert.equal(get.status, 405);
});

test("facilitator recusa ou falha", async (t) => {
  const { srv, wallet, newInvoice } = await setup(t);

  await t.test("verify inválido: 402 com o motivo do facilitator", async () => {
    srv.facilitator.override.verify = async () => ({ isValid: false, invalidReason: "invalid_exact_evm_insufficient_balance" });
    const inv = await newInvoice();
    const { res, body } = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(res.status, 402);
    assert.equal(body.error, "invalid_exact_evm_insufficient_balance");
    srv.facilitator.override = {};
  });

  await t.test("facilitator fora do ar: 502 e a cobrança continua pendente", async () => {
    srv.facilitator.override.verify = async () => {
      throw new Error("ECONNREFUSED");
    };
    const inv = await newInvoice();
    const { res } = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(res.status, 502);
    srv.facilitator.override = {};
    // tenta de novo com o facilitator de volta: paga
    const retry = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(retry.res.status, 200);
  });

  await t.test("settle falha sem transferir: 402 e volta a pending", async () => {
    srv.facilitator.override.settle = async () => ({
      success: false,
      errorReason: "invalid_exact_evm_transaction_failed",
      transaction: "",
      network: "eip155:11155111",
    });
    const inv = await newInvoice();
    const { res, body } = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(res.status, 402);
    assert.equal(body.error, "invalid_exact_evm_transaction_failed");
    const stored = await srv.store.get(inv.id);
    assert.equal(stored.status, "pending");
    srv.facilitator.override = {};
  });
});

test("reconciliação on-chain", async (t) => {
  const { srv, wallet, newInvoice } = await setup(t);

  await t.test("outro liquidou antes (celular malicioso): nonce usado -> confere on-chain -> 200", async () => {
    const inv = await newInvoice();
    const payload = await buildPayment(wallet.account, inv);
    const a = payload.payload.authorization;
    srv.fakeUsdc.transfer(a.from, a.to, a.value, a.nonce); // liquidação por fora do servidor
    const { res, body } = await pay(srv.base, inv.id, payload);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.invoice.payment.via, "onchain");
    assert.equal(srv.facilitator.calls.settle, 0);
  });

  await t.test("settle lança, mas a transferência aconteceu: 200 via on-chain", async () => {
    srv.facilitator.override.settle = async (payload) => {
      const a = payload.payload.authorization;
      srv.fakeUsdc.transfer(a.from, a.to, a.value, a.nonce);
      throw new Error("timeout esperando o recibo");
    };
    const inv = await newInvoice();
    const { res, body } = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.invoice.payment.via, "onchain");
    srv.facilitator.override = {};
  });

  await t.test("nonce usado numa transferência que NÃO paga a cobrança: 409 e failed", async () => {
    const inv = await newInvoice();
    srv.fakeUsdc.transfer(wallet.account.address, newWallet().account.address, "10000", inv.id);
    const { res, body } = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
    assert.equal(res.status, 409);
    assert.equal(body.error, "nonce_used_elsewhere");
    assert.equal(body.invoice.status, "failed");
  });
});

test("dois pagamentos ao mesmo tempo: só um liquida", async (t) => {
  const { srv, wallet, newInvoice } = await setup(t);
  const inv = await newInvoice();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const original = srv.facilitator.verify;
  srv.facilitator.override.verify = async (p, r) => {
    await gate; // segura o 1º dentro da trava
    srv.facilitator.override = {};
    return original.call(srv.facilitator, p, r);
  };
  const first = pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await pay(srv.base, inv.id, await buildPayment(wallet.account, inv));
  release();
  const firstDone = await first;
  assert.equal(firstDone.res.status, 200);
  assert.equal(second.res.status, 409);
  assert.equal(second.body.error, "settlement_in_progress");
  assert.equal(srv.fakeUsdc.used.size, 1);
});
