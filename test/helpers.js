// Apoio dos testes: app NestJS em processo (compilado em dist/) com os providers de infraestrutura
// trocados, token EIP-3009 falso e facilitator OFICIAL do x402 rodando local.
//
// O facilitator é o ExactEvmScheme do @x402/evm (a mesma lógica do facilitator público): confere
// assinatura (viem), destinatário, valor, janela de tempo, esquema, rede e domínio. Só a
// blockchain é falsa (saldo, nonce usado, transferWithAuthorization), para não gastar token nem
// depender de rede.
const crypto = require("node:crypto");
const { verifyTypedData, getAddress } = require("viem");
const { privateKeyToAccount, generatePrivateKey } = require("viem/accounts");
const { ExactEvmScheme } = require("@x402/evm/exact/facilitator");
require("reflect-metadata");
const { Test } = require("@nestjs/testing");
const { AppModule } = require("../dist/app.module");
const { configureApp } = require("../dist/bootstrap");
const { APP_CONFIG, CLOCK, INVOICE_STORE, FACILITATOR, CHAIN_READER, NOTIFIER } = require("../dist/common/tokens");
const { MemoryInvoiceStore } = require("../dist/store/memory.store");
const { DOMAIN, TYPES } = require("../dist/token/token");
const { encodeHeader } = require("../dist/x402/x402");

const API_KEY = "chave-de-teste-do-lojista";
const FACILITATOR_ADDRESS = "0x000000000000000000000000000000000000fAc1";

function randomHash() {
  return "0x" + crypto.randomBytes(32).toString("hex");
}

/** Token EIP-3009 falso: nonces usados, transferências e um signer de facilitator para o ExactEvmScheme. */
function createFakeUsdc() {
  const asset = getAddress(DOMAIN.verifyingContract);
  const used = new Map(); // "from:nonce" -> hash da transação
  const txs = new Map(); // hash -> { from, to, value, nonce }
  const key = (from, nonce) => `${String(from).toLowerCase()}:${String(nonce).toLowerCase()}`;

  function transfer(from, to, value, nonce) {
    if (used.has(key(from, nonce))) throw new Error("execution reverted: FiatTokenV2: authorization is used or canceled");
    const hash = randomHash();
    used.set(key(from, nonce), hash);
    txs.set(hash, { from, to, value: BigInt(value), nonce });
    return hash;
  }

  const signer = {
    getAddresses: () => [FACILITATOR_ADDRESS],
    async getCode({ address }) {
      return address.toLowerCase() === asset.toLowerCase() ? "0x6080" : "0x";
    },
    async readContract({ functionName, args }) {
      switch (functionName) {
        case "balanceOf":
          return 10n ** 12n;
        case "name":
          return DOMAIN.name;
        case "version":
          return DOMAIN.version;
        case "authorizationState":
          return used.has(key(args[0], args[1]));
        case "transferWithAuthorization": // simulação
          if (used.has(key(args[0], args[5]))) {
            throw new Error("execution reverted: FiatTokenV2: authorization is used or canceled");
          }
          return undefined;
        default:
          throw new Error("readContract não simulado: " + functionName);
      }
    },
    verifyTypedData: (args) => verifyTypedData(args),
    async writeContract({ functionName, args }) {
      if (functionName !== "transferWithAuthorization") throw new Error("writeContract não simulado: " + functionName);
      const [from, to, value, , , nonce] = args;
      return transfer(from, to, value, nonce);
    },
    async sendTransaction() {
      throw new Error("sendTransaction não simulado");
    },
    async waitForTransactionReceipt() {
      return { status: "success" };
    },
  };

  // Mesma interface de lib/chain.js.
  const chain = {
    calls: 0,
    async findAuthorizationPayment({ from, nonce, payTo, amount }) {
      chain.calls++;
      const tx = used.get(key(from, nonce));
      if (!tx) return { used: false };
      const t = txs.get(tx);
      return {
        used: true,
        transaction: tx,
        matches: t.to.toLowerCase() === payTo.toLowerCase() && t.value === BigInt(amount),
      };
    },
  };

  return { asset, signer, chain, used, txs, transfer };
}

/** Facilitator oficial (local) com contadores; `override` troca verify/settle por respostas fixas. */
function createLocalFacilitator(fakeUsdc) {
  const scheme = new ExactEvmScheme(fakeUsdc.signer);
  const facilitator = {
    kind: "local",
    calls: { verify: 0, settle: 0 },
    override: {},
    async verify(payload, requirements) {
      facilitator.calls.verify++;
      if (facilitator.override.verify) return facilitator.override.verify(payload, requirements);
      return scheme.verify(payload, requirements);
    },
    async settle(payload, requirements) {
      facilitator.calls.settle++;
      if (facilitator.override.settle) return facilitator.override.settle(payload, requirements);
      return scheme.settle(payload, requirements);
    },
  };
  return facilitator;
}

function createRecordingNotifier() {
  const sent = [];
  return {
    enabled: true,
    sent,
    async invoiceCreated(invoice) {
      sent.push(invoice);
      return { sent: true };
    },
  };
}

/** Sobe o app Nest com dependências falsas numa porta livre (os módulos e controllers são os reais). */
async function startTestServer({ now, config = {}, withChain = true } = {}) {
  const fakeUsdc = createFakeUsdc();
  const facilitator = createLocalFacilitator(fakeUsdc);
  const notifier = createRecordingNotifier();
  const store = new MemoryInvoiceStore();
  const appConfig = { merchantApiKey: API_KEY, maxTimeoutSeconds: 120, rpcUrl: "http://unused", ntfyUrl: "http://unused", isVercel: false, ...config };
  const noChain = { findAuthorizationPayment: async () => ({ used: false }) };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG).useValue(appConfig)
    .overrideProvider(CLOCK).useValue({ now: now || (() => Date.now()) })
    .overrideProvider(INVOICE_STORE).useValue(store)
    .overrideProvider(FACILITATOR).useValue(facilitator)
    .overrideProvider(CHAIN_READER).useValue(withChain ? fakeUsdc.chain : noChain)
    .overrideProvider(NOTIFIER).useValue(notifier)
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ bodyParser: false, logger: false }));
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  return { base, store, fakeUsdc, facilitator, notifier, close: () => app.close() };
}

function newWallet() {
  const privateKey = generatePrivateKey();
  return { privateKey, account: privateKeyToAccount(privateKey) };
}

async function createInvoiceVia(base, body, apiKey = API_KEY) {
  const res = await fetch(base + "/invoice", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  return { res, body: await res.json() };
}

/**
 * Monta o pagamento como o cliente oficial do x402 (createEIP3009Payload): validAfter "0",
 * validBefore = agora + maxTimeoutSeconds, assinatura viem. `tamper` mexe na autorização ANTES de
 * assinar; `after` mexe no payload DEPOIS de assinar.
 */
async function buildPayment(account, invoice, { nowSec = Math.floor(Date.now() / 1000), tamper, after } = {}) {
  const requirements = invoice.paymentRequirements;
  const authorization = {
    from: account.address,
    to: requirements.payTo,
    value: requirements.amount,
    validAfter: "0",
    validBefore: String(nowSec + requirements.maxTimeoutSeconds),
    nonce: invoice.id,
  };
  if (tamper) tamper(authorization);
  const signature = await account.signTypedData({
    domain: DOMAIN,
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      ...authorization,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
    },
  });
  const payload = { x402Version: 2, accepted: { ...requirements }, payload: { authorization, signature } };
  if (after) after(payload);
  return payload;
}

async function pay(base, invoiceId, payload, { path } = {}) {
  const headers = {};
  if (payload !== undefined) headers["PAYMENT-SIGNATURE"] = typeof payload === "string" ? payload : encodeHeader(payload);
  const res = await fetch(base + (path || `/invoice/${invoiceId}/payment`), { method: "POST", headers });
  return { res, body: await res.json() };
}

module.exports = {
  API_KEY,
  createFakeUsdc,
  createLocalFacilitator,
  startTestServer,
  newWallet,
  createInvoiceVia,
  buildPayment,
  pay,
  randomHash,
};
