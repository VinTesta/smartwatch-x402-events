// App com as dependências reais, montado a partir das variáveis de ambiente (uma vez por processo:
// na Vercel, por instância da função; no server.js, pela vida do servidor).
const { createApp } = require("./app.js");
const { storeFromEnv } = require("./store.js");
const { createFacilitatorClient } = require("./facilitator.js");
const { createLocalFacilitator } = require("./local-facilitator.js");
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
    // Precisa cobrir a assinatura (~21 s no Bip 6), o envio e a liquidação (~12 s por bloco na Sepolia).
    maxTimeoutSeconds: intEnv(env.MAX_TIMEOUT_SECONDS, DEFAULT_MAX_TIMEOUT_SECONDS),
  };
}

/**
 * Facilitator, em ordem de preferência:
 *   FACILITATOR_PRIVATE_KEY -> próprio, dentro do servidor (lib/local-facilitator.js); a carteira
 *                              paga o gás e precisa de ETH na Sepolia
 *   FACILITATOR_URL         -> um facilitator externo por HTTP (lib/facilitator.js)
 *   nenhum                  -> pagamentos respondem 502 com a explicação
 */
function facilitatorFromEnv(env, rpcUrl) {
  if (env.FACILITATOR_PRIVATE_KEY) return createLocalFacilitator({ privateKey: env.FACILITATOR_PRIVATE_KEY, rpcUrl });
  if (env.FACILITATOR_URL) return createFacilitatorClient({ url: env.FACILITATOR_URL });
  const missing = async () => {
    throw new Error("nenhum facilitator configurado (defina FACILITATOR_PRIVATE_KEY no servidor)");
  };
  return { kind: "none", verify: missing, settle: missing };
}

let app = null;

function getDefaultApp(env = process.env) {
  if (app) return app;
  const rpcUrl = env.RPC_URL || DEFAULT_RPC_URL;
  app = createApp({
    store: storeFromEnv(env),
    facilitator: facilitatorFromEnv(env, rpcUrl),
    chain: createChainClient({ rpcUrl }),
    notifier: createNotifier({ baseUrl: env.NTFY_URL || undefined, topic: env.NTFY_TOPIC || undefined }),
    config: configFromEnv(env),
  });
  return app;
}

module.exports = { getDefaultApp, configFromEnv, facilitatorFromEnv };
