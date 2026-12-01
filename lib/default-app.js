// App com as dependências reais, montado a partir das variáveis de ambiente (uma vez por processo:
// na Vercel, por instância da função; no server.js, pela vida do servidor).
const { createApp } = require("./app.js");
const { storeFromEnv } = require("./store.js");
const { createFacilitatorClient, DEFAULT_FACILITATOR_URL } = require("./facilitator.js");
const { createChainClient, DEFAULT_RPC_URL } = require("./chain.js");
const { createNotifier } = require("./notify.js");

const DEFAULT_MAX_TIMEOUT_SECONDS = 120;

function intEnv(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function configFromEnv(env = process.env) {
  return {
    merchantApiKey: env.MERCHANT_API_KEY || "",
    payTo: env.PAY_TO || undefined,
    ttlSeconds: intEnv(env.INVOICE_TTL, undefined),
    // Janela da autorização (validBefore = agora + isto), contada no relógio na hora de assinar.
    // Precisa cobrir a assinatura (~21 s no Bip 6), o envio e a liquidação.
    maxTimeoutSeconds: intEnv(env.MAX_TIMEOUT_SECONDS, DEFAULT_MAX_TIMEOUT_SECONDS),
  };
}

let app = null;

function getDefaultApp(env = process.env) {
  if (app) return app;
  app = createApp({
    store: storeFromEnv(env),
    facilitator: createFacilitatorClient({ url: env.FACILITATOR_URL || DEFAULT_FACILITATOR_URL }),
    chain: createChainClient({ rpcUrl: env.RPC_URL || DEFAULT_RPC_URL }),
    notifier: createNotifier({ baseUrl: env.NTFY_URL || undefined, topic: env.NTFY_TOPIC || undefined }),
    config: configFromEnv(env),
  });
  return app;
}

module.exports = { getDefaultApp, configFromEnv };
