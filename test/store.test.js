// As duas implementações do store passam pelo mesmo roteiro. O Upstash é testado contra um
// servidor REST falso que interpreta só os comandos usados (SET NX/EX, GET, MGET, ZADD,
// ZREVRANGE, DEL), no formato da API REST do Upstash: POST <url> com ["CMD", ...args] -> { result }.
const test = require("node:test");
const assert = require("node:assert/strict");
const { MemoryInvoiceStore } = require("../dist/store/memory.store");
const { UpstashInvoiceStore } = require("../dist/store/upstash.store");
const createMemoryStore = () => new MemoryInvoiceStore();
const createUpstashStore = ({ url, token, fetchImpl }) => new UpstashInvoiceStore(url, token, "x402:", fetchImpl);

function fakeUpstashFetch(token) {
  const kv = new Map();
  const zsets = new Map();
  const expires = new Map();
  const alive = (k) => !expires.has(k) || expires.get(k) > Date.now();
  const commands = [];

  function run([cmd, ...args]) {
    commands.push(cmd);
    switch (cmd) {
      case "SET": {
        const [key, value, ...opts] = args;
        const nx = opts.includes("NX");
        const exIdx = opts.indexOf("EX");
        if (nx && kv.has(key) && alive(key)) return null;
        kv.set(key, value);
        if (exIdx >= 0) expires.set(key, Date.now() + Number(opts[exIdx + 1]) * 1000);
        else expires.delete(key);
        return "OK";
      }
      case "GET":
        return kv.has(args[0]) && alive(args[0]) ? kv.get(args[0]) : null;
      case "MGET":
        return args.map((k) => (kv.has(k) && alive(k) ? kv.get(k) : null));
      case "DEL":
        return kv.delete(args[0]) ? 1 : 0;
      case "ZADD": {
        const [key, score, member] = args;
        if (!zsets.has(key)) zsets.set(key, new Map());
        zsets.get(key).set(member, Number(score));
        return 1;
      }
      case "ZREVRANGE": {
        const [key, start, stop] = args.map((a, i) => (i ? Number(a) : a));
        const entries = [...(zsets.get(key) || new Map())].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
        return entries.slice(start, stop + 1).map(([m]) => m);
      }
      default:
        throw new Error("comando não simulado: " + cmd);
    }
  }

  const fetchImpl = async (url, init) => {
    if (init.headers.Authorization !== `Bearer ${token}`) {
      return new Response(JSON.stringify({ error: "WRONGPASS" }), { status: 401 });
    }
    const body = JSON.parse(init.body);
    assert.ok(body.every((a) => typeof a === "string"), "argumentos sempre string");
    return new Response(JSON.stringify({ result: run(body) }), { status: 200 });
  };
  fetchImpl.commands = commands;
  return fetchImpl;
}

function invoice(id, payer, createdAtSec) {
  return { id, payer, status: "pending", createdAt: new Date(createdAtSec * 1000).toISOString() };
}

for (const [name, make] of [
  ["memória", () => createMemoryStore()],
  ["upstash (REST falso)", () => createUpstashStore({ url: "https://fake.upstash.io/", token: "t", fetchImpl: fakeUpstashFetch("t") })],
]) {
  test(`store: ${name}`, async () => {
    const store = make();
    const A = "0x" + "a".repeat(40);
    const B = "0x" + "B".repeat(40);
    const id = (n) => "0x" + String(n).padStart(64, "0");

    assert.equal(await store.create(invoice(id(1), A, 100)), true);
    assert.equal(await store.create(invoice(id(1), A, 100)), false, "id repetido");
    await store.create(invoice(id(2), A, 200));
    await store.create(invoice(id(3), B, 150));

    assert.deepEqual((await store.listByPayer(A.toUpperCase().replace("0X", "0x"))).map((i) => i.id), [id(2), id(1)]);
    assert.deepEqual((await store.listByPayer(B, { max: 5 })).map((i) => i.id), [id(3)]);
    assert.deepEqual(await store.listByPayer("0x" + "c".repeat(40)), []);

    const got = await store.get(id(1));
    got.status = "paid";
    assert.equal((await store.get(id(1))).status, "pending", "get devolve cópia");
    await store.save(got);
    assert.equal((await store.get(id(1))).status, "paid");
    assert.equal(await store.get(id(9)), null);

    assert.equal(await store.acquireLock(id(1), 60), true);
    assert.equal(await store.acquireLock(id(1), 60), false, "trava ocupada");
    await store.releaseLock(id(1));
    assert.equal(await store.acquireLock(id(1), 60), true, "trava liberada");
  });
}

test("store upstash: erro do Redis vira exceção (não some em silêncio)", async () => {
  const store = createUpstashStore({ url: "https://fake.upstash.io", token: "errado", fetchImpl: fakeUpstashFetch("t") });
  await assert.rejects(store.get("0x01"), /Upstash: WRONGPASS/);
});
