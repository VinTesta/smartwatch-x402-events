// Persistência das cobranças. Duas implementações com a mesma interface:
//   - memória: servidor local e testes (some quando o processo reinicia);
//   - Upstash Redis (REST): Vercel, onde cada função é sem estado.
//
// Interface (tudo assíncrono):
//   create(invoice) -> boolean     grava se o id ainda não existe
//   get(id) -> invoice | null
//   save(invoice)                  sobrescreve (chamar só com a trava da cobrança)
//   listByPayer(payer, { max }) -> invoice[]   mais nova primeiro
//   acquireLock(id, ttlSeconds) -> boolean     trava da liquidação (expira sozinha)
//   releaseLock(id)

function clone(obj) {
  return obj === null || obj === undefined ? obj : JSON.parse(JSON.stringify(obj));
}

function createMemoryStore() {
  const invoices = new Map();
  const byPayer = new Map(); // payer (minúsculas) -> ids em ordem de criação
  const locks = new Map(); // id -> expira em (ms)

  return {
    kind: "memory",
    async create(invoice) {
      if (invoices.has(invoice.id)) return false;
      invoices.set(invoice.id, clone(invoice));
      const key = invoice.payer.toLowerCase();
      if (!byPayer.has(key)) byPayer.set(key, []);
      byPayer.get(key).push(invoice.id);
      return true;
    },
    async get(id) {
      return clone(invoices.get(id) || null);
    },
    async save(invoice) {
      invoices.set(invoice.id, clone(invoice));
    },
    async listByPayer(payer, { max = 100 } = {}) {
      const ids = byPayer.get(String(payer).toLowerCase()) || [];
      return ids.slice(-max).reverse().map((id) => clone(invoices.get(id)));
    },
    async acquireLock(id, ttlSeconds) {
      const now = Date.now();
      const until = locks.get(id);
      if (until && until > now) return false;
      locks.set(id, now + ttlSeconds * 1000);
      return true;
    },
    async releaseLock(id) {
      locks.delete(id);
    },
  };
}

/**
 * Upstash Redis pela API REST (sem dependência): POST <url> com o comando em JSON, ex.
 * ["SET", "chave", "valor", "NX"] -> { result }. Chaves:
 *   <prefix>inv:<id>      JSON da cobrança
 *   <prefix>payer:<addr>  sorted set (score = createdAt) com os ids do pagador
 *   <prefix>lock:<id>     trava da liquidação (SET NX EX)
 */
function createUpstashStore({ url, token, prefix = "x402:", fetchImpl = fetch }) {
  const base = String(url).replace(/\/+$/, "");

  async function cmd(...args) {
    const res = await fetchImpl(base, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args.map(String)),
    });
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      // resposta não JSON: tratada abaixo
    }
    if (!res.ok || !data || data.error) {
      throw new Error("Upstash: " + ((data && data.error) || "HTTP " + res.status));
    }
    return data.result;
  }

  const invKey = (id) => `${prefix}inv:${id}`;
  const payerKey = (payer) => `${prefix}payer:${String(payer).toLowerCase()}`;
  const lockKey = (id) => `${prefix}lock:${id}`;

  return {
    kind: "upstash",
    async create(invoice) {
      const ok = await cmd("SET", invKey(invoice.id), JSON.stringify(invoice), "NX");
      if (ok !== "OK") return false;
      // Não é atômico com o SET: se falhar aqui, a cobrança existe mas não aparece na lista.
      await cmd("ZADD", payerKey(invoice.payer), Math.floor(Date.parse(invoice.createdAt) / 1000), invoice.id);
      return true;
    },
    async get(id) {
      const raw = await cmd("GET", invKey(id));
      return raw ? JSON.parse(raw) : null;
    },
    async save(invoice) {
      await cmd("SET", invKey(invoice.id), JSON.stringify(invoice));
    },
    async listByPayer(payer, { max = 100 } = {}) {
      const ids = await cmd("ZREVRANGE", payerKey(payer), 0, max - 1);
      if (!ids || !ids.length) return [];
      const raws = await cmd("MGET", ...ids.map(invKey));
      return raws.filter(Boolean).map((raw) => JSON.parse(raw));
    },
    async acquireLock(id, ttlSeconds) {
      return (await cmd("SET", lockKey(id), "1", "NX", "EX", ttlSeconds)) === "OK";
    },
    async releaseLock(id) {
      await cmd("DEL", lockKey(id));
    },
  };
}

// Variável pelo nome exato ou com prefixo (a integração da Vercel deixa escolher um prefixo,
// ex.: STORAGE_KV_REST_API_URL).
function findEnv(env, name) {
  if (env[name]) return env[name];
  const key = Object.keys(env).find((k) => k.endsWith("_" + name) && env[k]);
  return key ? env[key] : undefined;
}

/** Upstash se houver credenciais (nomes da integração da Vercel ou do Upstash); senão memória. */
function storeFromEnv(env = process.env) {
  const url = findEnv(env, "KV_REST_API_URL") || findEnv(env, "UPSTASH_REDIS_REST_URL");
  const token = findEnv(env, "KV_REST_API_TOKEN") || findEnv(env, "UPSTASH_REDIS_REST_TOKEN");
  if (url && token) return createUpstashStore({ url, token, prefix: env.STORE_PREFIX || "x402:" });
  if (env.VERCEL) {
    console.warn("[store] sem credenciais do Upstash: usando memória, que NÃO persiste entre invocações na Vercel");
  }
  return createMemoryStore();
}

module.exports = { createMemoryStore, createUpstashStore, storeFromEnv, findEnv };
