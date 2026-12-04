// Clientes externos com fetch falso (facilitator HTTP, ntfy), configuração e a entrada da Vercel.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { HttpFacilitator } = require("../dist/facilitator/http.facilitator");
const { FacilitatorError } = require("../dist/facilitator/facilitator");
const { NtfyNotifier, DisabledNotifier, notificationText } = require("../dist/notifications/notifier");
const { loadConfig } = require("../dist/config/app-config");
const { storeFromConfig } = require("../dist/store/store.module");
const { startTestServer } = require("./helpers.js");

const createFacilitatorClient = ({ url = "https://x402.org/facilitator", fetchImpl }) => new HttpFacilitator(url, fetchImpl);
const createNotifier = ({ topic, fetchImpl }) => (topic ? new NtfyNotifier("https://ntfy.sh", topic, fetchImpl) : new DisabledNotifier());
const storeFromEnv = (env) => storeFromConfig(loadConfig(env));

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

test("entrada da Vercel (dist/serverless): o handler serve as rotas do app Nest", async (t) => {
  const { handler } = require("../dist/serverless");
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).network, "eip155:11155111");
  const list = await fetch(base + "/invoice");
  assert.equal(list.status, 400);
  const missing = await fetch(base + "/invoice/0x" + "ab".repeat(32) + "/payment/", { method: "POST" });
  assert.equal(missing.status, 404);
});

test("entrada da Vercel: restaura o caminho original quando a função recebe /api/nest?__path=", async () => {
  const { restoreOriginalUrl } = require("../dist/serverless");
  const id = "0x" + "ab".repeat(32);
  const cases = [
    ["/api/nest?__path=invoice&payer=0x1&status=pending", "/invoice?payer=0x1&status=pending"],
    [`/api/nest?__path=invoice/${id}/payment`, `/invoice/${id}/payment`],
    ["/api/nest?__path=", "/"],
    ["/invoice?payer=0x1&__path=invoice", "/invoice?payer=0x1"], // a plataforma já entregou o original
    ["/health", "/health"],
  ];
  for (const [input, expected] of cases) {
    const req = { url: input };
    restoreOriginalUrl(req);
    assert.equal(req.url, expected, input);
  }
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
