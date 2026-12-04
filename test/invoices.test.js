// POST /invoice (criação) e GET /invoice (listagem por carteira).
const test = require("node:test");
const assert = require("node:assert/strict");
const { getAddress } = require("viem");
const { startTestServer, newWallet, createInvoiceVia, API_KEY } = require("./helpers.js");
const { invoiceId } = require("../dist/invoices/invoice.model");
const { DOMAIN } = require("../dist/token/token");
const { PaymentRequirementsV2Schema } = require("@x402/core/schemas");

test("POST /invoice", async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const payer = newWallet().account.address;
  const payTo = newWallet().account.address;

  await t.test("sem a chave do lojista: 401", async () => {
    const { res, body } = await createInvoiceVia(srv.base, { payer, payTo, amount: "10000" }, "errada");
    assert.equal(res.status, 401);
    assert.equal(body.error, "unauthorized");
  });

  await t.test("cria, devolve requisitos x402 válidos e avisa", async () => {
    const { res, body } = await createInvoiceVia(srv.base, {
      payer: payer.toLowerCase(),
      payTo,
      amount: "10000",
      description: "Café",
    });
    assert.equal(res.status, 201);
    const inv = body.invoice;
    assert.match(inv.id, /^0x[0-9a-f]{64}$/);
    assert.equal(inv.status, "pending");
    assert.equal(inv.payer, payer); // normalizado com checksum
    assert.equal(inv.payTo, payTo);
    assert.equal(inv.network, `eip155:${DOMAIN.chainId}`);
    // O id é recalculável a partir dos campos + salt.
    const createdAt = Date.parse(inv.createdAt) / 1000;
    assert.equal(
      invoiceId({ payer, payTo, asset: inv.asset, amount: "10000", chainId: DOMAIN.chainId, createdAt, salt: inv.salt }),
      inv.id
    );
    // Requisitos no formato oficial do x402 v2.
    assert.ok(PaymentRequirementsV2Schema.safeParse(inv.paymentRequirements).success);
    assert.deepEqual(inv.paymentRequirements, {
      scheme: "exact",
      network: `eip155:${DOMAIN.chainId}`,
      asset: getAddress(DOMAIN.verifyingContract),
      amount: "10000",
      payTo,
      maxTimeoutSeconds: 120,
      extra: { name: DOMAIN.name, version: DOMAIN.version },
    });
    assert.equal(body.notification.sent, true);
    assert.equal(srv.notifier.sent.at(-1).id, inv.id);
  });

  await t.test("entradas inválidas: 400", async () => {
    const cases = [
      { payTo, amount: "1" }, // sem payer
      { payer, amount: "1" }, // sem payTo e sem PAY_TO
      { payer, payTo, amount: "0" },
      { payer, payTo, amount: "-5" },
      { payer, payTo, amount: "1.5" },
      { payer, payTo, amount: 1.5 },
      { payer, payTo, amount: "1", ttlSeconds: 10 },
      { payer, payTo, amount: "1", description: "x".repeat(141) },
      // checksum EIP-55 errado (troca a caixa de uma letra)
      { payer: payer.replace(/[a-f]/, (c) => c.toUpperCase()), payTo, amount: "1" },
    ];
    for (const c of cases) {
      const { res, body } = await createInvoiceVia(srv.base, c);
      assert.equal(res.status, 400, JSON.stringify(c));
      assert.equal(body.error, "invalid_invoice");
    }
  });

  await t.test("PAY_TO do servidor vale quando o corpo não traz payTo", async () => {
    const srv2 = await startTestServer({ config: { payTo } });
    try {
      const { res, body } = await createInvoiceVia(srv2.base, { payer, amount: 5 });
      assert.equal(res.status, 201);
      assert.equal(body.invoice.payTo, payTo);
      assert.equal(body.invoice.amount, "5");
    } finally {
      await srv2.close();
    }
  });

  await t.test("sem MERCHANT_API_KEY no servidor: 503 (não cria sem dono)", async () => {
    const srv3 = await startTestServer({ config: { merchantApiKey: "" } });
    try {
      const { res } = await createInvoiceVia(srv3.base, { payer, payTo, amount: "1" }, "");
      assert.equal(res.status, 503);
    } finally {
      await srv3.close();
    }
  });
});

test("GET /invoice", async (t) => {
  let nowMs = Date.parse("2026-12-01T12:00:00Z");
  const srv = await startTestServer({ now: () => nowMs });
  t.after(srv.close);
  const payer = newWallet().account.address;
  const other = newWallet().account.address;
  const payTo = newWallet().account.address;

  const ids = [];
  for (let i = 1; i <= 4; i++) {
    nowMs += 1000;
    const { body } = await createInvoiceVia(srv.base, { payer, payTo, amount: String(i), ttlSeconds: i === 1 ? 60 : 3600 });
    ids.push(body.invoice.id);
  }
  await createInvoiceVia(srv.base, { payer: other, payTo, amount: "99" });

  const list = async (query) => {
    const res = await fetch(srv.base + "/invoice" + query);
    return { res, body: await res.json() };
  };

  await t.test("só as da carteira, mais nova primeiro, com hora do servidor", async () => {
    const { res, body } = await list(`?payer=${payer.toLowerCase()}`);
    assert.equal(res.status, 200);
    assert.deepEqual(body.invoices.map((i) => i.id), [...ids].reverse());
    assert.equal(body.payer, payer);
    assert.equal(body.now, Math.floor(nowMs / 1000));
  });

  await t.test("vencida aparece como expired; filtro por status e limite", async () => {
    nowMs += 120 * 1000; // a 1ª (ttl 60 s) venceu
    const all = await list(`?payer=${payer}`);
    assert.equal(all.body.invoices.at(-1).status, "expired");
    const pending = await list(`?payer=${payer}&status=pending&limit=2`);
    assert.deepEqual(pending.body.invoices.map((i) => i.id), [ids[3], ids[2]]);
  });

  await t.test("parâmetros inválidos: 400", async () => {
    for (const q of ["", "?payer=0x123", `?payer=${payer}&status=foo`, `?payer=${payer}&limit=0`, `?payer=${payer}&limit=51`]) {
      const { res } = await list(q);
      assert.equal(res.status, 400, q);
    }
  });

  await t.test("método não suportado: 405", async () => {
    const res = await fetch(srv.base + "/invoice", { method: "DELETE" });
    assert.equal(res.status, 405);
  });

  await t.test("a chave do lojista não é exigida para listar", async () => {
    const res = await fetch(srv.base + `/invoice?payer=${payer}`, { headers: { Authorization: "Bearer " + API_KEY } });
    assert.equal(res.status, 200);
  });
});
