// Configuração do servidor, lida UMA vez das variáveis de ambiente (ver .env.example).
// O token de pagamento NÃO é configurável: fica fixo em src/token/token.ts, como no relógio.
export interface UpstashConfig {
  url: string;
  token: string;
  prefix: string;
}

export interface AppConfig {
  merchantApiKey: string;
  payTo?: string;
  ttlSeconds?: number;
  maxTimeoutSeconds: number;
  rpcUrl: string;
  facilitatorPrivateKey?: string;
  facilitatorUrl?: string;
  ntfyTopic?: string;
  ntfyUrl: string;
  upstash?: UpstashConfig;
  isVercel: boolean;
}

export const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
export const DEFAULT_NTFY_URL = "https://ntfy.sh";
const DEFAULT_MAX_TIMEOUT_SECONDS = 120;

type Env = Record<string, string | undefined>;

function intEnv(value: string | undefined): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Variável pelo nome exato ou com prefixo (a integração da Vercel deixa escolher um, ex.: STORAGE_KV_REST_API_URL). */
export function findEnv(env: Env, name: string): string | undefined {
  if (env[name]) return env[name];
  const key = Object.keys(env).find((k) => k.endsWith("_" + name) && env[k]);
  return key ? env[key] : undefined;
}

export function loadConfig(env: Env = process.env): AppConfig {
  const upstashUrl = findEnv(env, "KV_REST_API_URL") || findEnv(env, "UPSTASH_REDIS_REST_URL");
  const upstashToken = findEnv(env, "KV_REST_API_TOKEN") || findEnv(env, "UPSTASH_REDIS_REST_TOKEN");
  return {
    merchantApiKey: env.MERCHANT_API_KEY || "",
    payTo: env.PAY_TO || undefined,
    ttlSeconds: intEnv(env.INVOICE_TTL),
    // Janela da autorização (validBefore = agora + isto), contada no relógio na hora de assinar.
    // Precisa cobrir a assinatura (~21 s no Bip 6), o envio e a liquidação (~12 s por bloco).
    maxTimeoutSeconds: intEnv(env.MAX_TIMEOUT_SECONDS) || DEFAULT_MAX_TIMEOUT_SECONDS,
    rpcUrl: env.RPC_URL || DEFAULT_RPC_URL,
    facilitatorPrivateKey: env.FACILITATOR_PRIVATE_KEY || undefined,
    facilitatorUrl: env.FACILITATOR_URL || undefined,
    ntfyTopic: env.NTFY_TOPIC || undefined,
    ntfyUrl: env.NTFY_URL || DEFAULT_NTFY_URL,
    upstash: upstashUrl && upstashToken ? { url: upstashUrl, token: upstashToken, prefix: env.STORE_PREFIX || "x402:" } : undefined,
    isVercel: Boolean(env.VERCEL),
  };
}
