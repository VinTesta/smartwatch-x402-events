// Clientes externos com fetch falso: facilitator HTTP e notificador ntfy. E o id da rota na Vercel.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFacilitatorClient, FacilitatorError } = require("../lib/facilitator.js");
const { createNotifier, notificationText } = require("../lib/notify.js");
const { paymentIdFrom } = require("../lib/app.js");
const { storeFromEnv } = require("../lib/store.js");
const { startTestServer } = require("./helpers.js");

test("facilitator HTTP: mesmo corpo do cliente oficial; recusa com status != 200 ainda é resposta", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith("/verify")) return new Response(JSON.stringify({ isValid: false, invalidReason: "x" }), { status: 400 });
    return new Response(JSON.stringify({ success: true, transaction: "0xabc", network: "eip155:11155111" }), { status: 200 });
  };
  const client = createFacilitatorClient({ url: "https://f.example/facilitator/", fetchImpl });
  const payload = { x402Version: 2, accepted: {}, payload: {} };
  const reqs = { scheme: "exact" };
  assert.deepEqual(await client.verify(payload, reqs), { isValid: false, invalidReason: "x" });
  assert.equal((await client.settle(payload, reqs)).success, true);
  assert.equal(calls[0].url, "https://f.example/facilitator/verify");
  assert.deepEqual(calls[0].body, { x402Version: 2, paymentPayload: payload, paymentRequirements: reqs });
});

test("facilitator HTTP: rede fora ou resposta sem o campo esperado viram FacilitatorError", async () => {
  const down = createFacilitatorClient({
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  await assert.rejects(down.verify({ x402Version: 2 }, {}), FacilitatorError);
  const weird = createFacilitatorClient({ fetchImpl: async () => new Response("<html>", { status: 502 }) });
  await assert.rejects(weird.settle({ x402Version: 2 }, {}), FacilitatorError);
});

test("ntfy: publica em JSON (UTF-8), sem endereço nem id no texto; sem tópico fica desligado", async () => {
  const sent = [];
  const notifier = createNotifier({
    topic: "topico-secreto",
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return new Response("{}", { status: 200 });
    },
  });
  const inv = { id: "0x" + "1".repeat(64), payer: "0x" + "2".repeat(40), payTo: "0x" + "3".repeat(40), amount: "10000", description: "Café" };
  assert.deepEqual(await notifier.invoiceCreated(inv), { sent: true });
  assert.equal(sent[0].url, "https://ntfy.sh/");
  assert.equal(sent[0].body.topic, "topico-secreto");
  assert.equal(sent[0].body.message, "0.01 USDT · Café");
  assert.ok(!JSON.stringify(sent[0].body).includes("0x"));
  assert.equal(notificationText({ amount: "1500000", description: "" }), "1.5 USDT");

  const off = createNotifier({});
  assert.equal((await off.invoiceCreated(inv)).sent, false);

  const failing = createNotifier({
    topic: "t",
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.deepEqual(await failing.invoiceCreated(inv), { sent: false, reason: "offline" });
});

test("id da rota de pagamento: rewrite da Vercel (req.query), caminho ou ?id=", () => {
  const id = "0x" + "a".repeat(64);
  assert.equal(paymentIdFrom({ query: { id }, url: "/api/invoice-payment" }), id);
  assert.equal(paymentIdFrom({ url: `/invoice/${id}/payment/` }), id);
  assert.equal(paymentIdFrom({ url: `/api/invoice-payment?id=${id}` }), id);
});

test("Upstash: aceita os nomes com prefixo que a integração da Vercel cria", () => {
  assert.equal(storeFromEnv({}).kind, "memory");
  assert.equal(storeFromEnv({ KV_REST_API_URL: "https://a.upstash.io", KV_REST_API_TOKEN: "t" }).kind, "upstash");
  assert.equal(storeFromEnv({ STORAGE_KV_REST_API_URL: "https://a.upstash.io", STORAGE_KV_REST_API_TOKEN: "t" }).kind, "upstash");
  assert.equal(storeFromEnv({ UPSTASH_REDIS_REST_URL: "https://a.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }).kind, "upstash");
  // só o token de leitura não serve
  assert.equal(storeFromEnv({ KV_REST_API_URL: "https://a.upstash.io", KV_REST_API_READ_ONLY_TOKEN: "t" }).kind, "memory");
});

test("GET /health: configuração sem segredos", async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const res = await fetch(srv.base + "/health");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.store, "memory");
  assert.equal(body.merchantKeyConfigured, true);
  assert.equal(body.network, "eip155:11155111");
  assert.ok(!JSON.stringify(body).includes("chave-de-teste-do-lojista"), "não expõe a chave do lojista");
});
