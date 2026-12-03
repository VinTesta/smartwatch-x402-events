// Rotas de cobrança x402. As dependências (store, facilitator, consulta on-chain, notificador)
// são injetadas: na Vercel e no server.js vêm do ambiente (lib/default-app.js); nos testes, falsas.
//
//   GET  /invoice?payer=0x..[&status=pending][&limit=10]  cobranças da carteira (mais nova primeiro)
//   POST /invoice                                         cria (Authorization: Bearer <MERCHANT_API_KEY>)
//   POST /invoice/{id}/payment                            recurso protegido x402 v2:
//        sem PAYMENT-SIGNATURE         -> 402 + PAYMENT-REQUIRED
//        pagamento inválido/divergente -> 402 + motivo
//        válido                        -> /verify + /settle no facilitator -> 200 + PAYMENT-RESPONSE
//        já paga 409 · vencida 410 · inexistente 404 · facilitator fora do ar 502
//   GET  /health                                          configuração (sem segredos), para diagnóstico
const crypto = require("node:crypto");
const { getAddress } = require("viem");
const { HttpError, sendJson, getHeader, requestUrl, readJsonBody, withErrors } = require("./http.js");
const { isAddress } = require("./invoice.js");
const {
  ID_RE,
  STATUSES,
  SETTLING_STALE_SECONDS,
  InvoiceInputError,
  parseCreateInput,
  createInvoice,
  effectiveStatus,
  publicInvoice,
} = require("./invoices.js");
const { HEADERS, encodeHeader, decodeHeader, paymentRequirements, paymentRequired, NETWORK } = require("./x402.js");
const { TOKEN } = require("./token.js");
const { checkPayment } = require("./payment.js");

const LOCK_TTL_SECONDS = SETTLING_STALE_SECONDS;
const LIST_SCAN_MAX = 100;
const LIST_DEFAULT = 10;
const LIST_MAX = 50;
const NONCE_ALREADY_USED = "invalid_exact_evm_nonce_already_used";

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** id da cobrança na rota de pagamento: parâmetro do rewrite da Vercel, caminho ou ?id=. */
function paymentIdFrom(req) {
  if (req.query && req.query.id) return Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const url = new URL(req.url || "/", "http://localhost");
  const match = url.pathname.match(/\/invoice\/([^/]+)\/payment\/?$/);
  return match ? match[1] : url.searchParams.get("id");
}

/**
 * @param {object} deps
 * @param {object} deps.store        lib/store.js
 * @param {object} deps.facilitator  { verify(payload, requirements), settle(payload, requirements) }
 * @param {object} [deps.chain]      lib/chain.js (reconciliação on-chain); sem ele, não reconcilia
 * @param {object} deps.notifier     lib/notify.js
 * @param {object} deps.config       { merchantApiKey, payTo?, ttlSeconds?, maxTimeoutSeconds }
 * @param {() => number} [deps.now] relógio em ms (testes)
 */
function createApp({ store, facilitator, chain = null, notifier, config, now = () => Date.now() }) {
  // ---------------------------------------------------------------- GET/POST /invoice
  async function handleInvoice(req, res) {
    if (req.method === "GET") return listInvoices(req, res);
    if (req.method === "POST") return createInvoiceRoute(req, res);
    res.setHeader("Allow", "GET, POST");
    throw new HttpError(405, "method_not_allowed", "use GET (listar) ou POST (criar)");
  }

  async function listInvoices(req, res) {
    const query = requestUrl(req).searchParams;
    const payer = query.get("payer");
    if (!isAddress(payer)) throw new HttpError(400, "invalid_payer", 'parâmetro "payer" obrigatório: endereço 0x + 40 hex');
    const status = query.get("status");
    if (status !== null && !STATUSES.includes(status)) {
      throw new HttpError(400, "invalid_status", `"status" deve ser um de: ${STATUSES.join(", ")}`);
    }
    const limit = query.has("limit") ? Number(query.get("limit")) : LIST_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) {
      throw new HttpError(400, "invalid_limit", `"limit" deve ser inteiro de 1 a ${LIST_MAX}`);
    }

    const nowMs = now();
    const stored = await store.listByPayer(payer, { max: LIST_SCAN_MAX });
    const invoices = stored
      .map((inv) => publicInvoice(inv, nowMs))
      .filter((inv) => !status || inv.status === status)
      .slice(0, limit);
    sendJson(res, 200, {
      ok: true,
      payer: getAddress(payer.toLowerCase()),
      count: invoices.length,
      // Hora do servidor: o relógio compara com a dele (a janela validBefore sai do relógio).
      now: Math.floor(nowMs / 1000),
      invoices,
    });
  }

  async function createInvoiceRoute(req, res) {
    if (!config.merchantApiKey) {
      throw new HttpError(503, "merchant_key_not_configured", "configure MERCHANT_API_KEY no servidor para criar cobranças");
    }
    if (!safeEqual(getHeader(req, "authorization") || "", `Bearer ${config.merchantApiKey}`)) {
      throw new HttpError(401, "unauthorized", "envie Authorization: Bearer <MERCHANT_API_KEY>");
    }
    const body = await readJsonBody(req);
    let input;
    try {
      input = parseCreateInput(body, { payTo: config.payTo, ttlSeconds: config.ttlSeconds });
    } catch (e) {
      if (e instanceof InvoiceInputError) throw new HttpError(400, "invalid_invoice", e.message);
      throw e;
    }
    const invoice = createInvoice(input, { nowMs: now(), maxTimeoutSeconds: config.maxTimeoutSeconds });
    if (!(await store.create(invoice))) throw new HttpError(409, "duplicate_invoice", "cobrança com este id já existe");
    const notification = await notifier.invoiceCreated(invoice);
    console.log(`[invoice] criada ${invoice.id} valor=${invoice.amount} aviso=${notification.sent}`);
    sendJson(res, 201, { ok: true, invoice: publicInvoice(invoice, now()), notification });
  }

  // ---------------------------------------------------------------- POST /invoice/{id}/payment
  async function handlePayment(req, res, rawId) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new HttpError(405, "method_not_allowed", "use POST");
    }
    const id = String(rawId || "").toLowerCase();
    if (!ID_RE.test(id)) throw new HttpError(400, "invalid_id", "id da cobrança inválido: esperado 0x + 64 hex");
    const invoice = await store.get(id);
    if (!invoice) throw new HttpError(404, "invoice_not_found", "cobrança não encontrada");

    const nowMs = now();
    const nowSec = Math.floor(nowMs / 1000);
    const resourceUrl = `${requestUrl(req).origin}/invoice/${id}/payment`;
    assertPayable(invoice, nowMs);

    const header = getHeader(req, HEADERS.paymentSignature);
    if (!header) {
      return send402(res, invoice, resourceUrl, nowSec, {
        message: `pague enviando a autorização assinada no header ${HEADERS.paymentSignature}`,
      });
    }

    let payload;
    try {
      payload = decodeHeader(header);
    } catch (e) {
      return send402(res, invoice, resourceUrl, nowSec, { error: "invalid_payment_header", message: e.message });
    }

    const local = await checkPayment(invoice, payload, nowSec);
    if (!local.ok) {
      console.log(`[payment] ${id} recusado localmente: ${local.error}`);
      return send402(res, invoice, resourceUrl, nowSec, local);
    }

    if (!(await store.acquireLock(id, LOCK_TTL_SECONDS))) {
      throw new HttpError(409, "settlement_in_progress", "já existe uma liquidação em andamento para esta cobrança");
    }
    try {
      const current = await store.get(id);
      assertPayable(current, now());
      const requirements = paymentRequirements(current);

      let verify;
      try {
        verify = await facilitator.verify(payload, requirements);
      } catch (e) {
        throw new HttpError(502, "facilitator_unavailable", "o facilitator não respondeu ao /verify: " + e.message);
      }
      if (!verify.isValid) {
        console.log(`[payment] ${id} recusado pelo facilitator: ${verify.invalidReason}`);
        if (verify.invalidReason === NONCE_ALREADY_USED) {
          const reconciled = await reconcileOnchain(res, current, local.authorization);
          if (reconciled) return;
        }
        return send402(res, current, resourceUrl, nowSec, {
          error: verify.invalidReason || "facilitator_rejected",
          message: verify.invalidMessage || "o facilitator recusou o pagamento",
          checks: local.checks,
          facilitator: verify,
        });
      }

      current.status = "settling";
      current.settlingSince = new Date(now()).toISOString();
      await store.save(current);

      let settle = null;
      let settleError = null;
      try {
        settle = await facilitator.settle(payload, requirements);
      } catch (e) {
        settleError = e;
      }
      if (settle && settle.success) {
        return finishPaid(res, current, local.authorization, {
          transaction: settle.transaction,
          network: settle.network || current.network,
          payer: settle.payer || local.authorization.from,
          via: "facilitator",
        });
      }

      // A liquidação falhou ou a resposta se perdeu: a transferência pode ter acontecido mesmo assim.
      if (await reconcileOnchain(res, current, local.authorization)) return;

      current.status = "pending";
      delete current.settlingSince;
      await store.save(current);
      if (settleError) {
        throw new HttpError(502, "facilitator_unavailable", "o facilitator não respondeu ao /settle: " + settleError.message);
      }
      console.log(`[payment] ${id} liquidação falhou: ${settle.errorReason}`);
      return send402(res, current, resourceUrl, nowSec, {
        error: settle.errorReason || "settle_failed",
        message: settle.errorMessage || "a liquidação falhou",
        checks: local.checks,
        facilitator: settle,
      });
    } finally {
      await store.releaseLock(id).catch((e) => console.warn("[payment] falha ao liberar a trava", e.message));
    }
  }

  function assertPayable(invoice, nowMs) {
    const status = effectiveStatus(invoice, nowMs);
    if (status === "paid") {
      throw new HttpError(409, "already_paid", "esta cobrança já foi paga", { invoice: publicInvoice(invoice, nowMs) });
    }
    if (status === "failed") {
      throw new HttpError(409, "invoice_failed", "esta cobrança não pode mais ser paga", { invoice: publicInvoice(invoice, nowMs) });
    }
    if (status === "expired") {
      throw new HttpError(410, "invoice_expired", "esta cobrança venceu", { invoice: publicInvoice(invoice, nowMs) });
    }
  }

  function send402(res, invoice, resourceUrl, nowSec, failure) {
    const required = paymentRequired(invoice, resourceUrl, failure.error);
    return sendJson(
      res,
      402,
      {
        ok: false,
        ...required,
        error: failure.error || "payment_required",
        message: failure.message,
        checks: failure.checks,
        facilitator: failure.facilitator,
        now: nowSec,
      },
      { [HEADERS.paymentRequired]: encodeHeader(required) }
    );
  }

  async function finishPaid(res, invoice, authorization, receipt) {
    invoice.status = "paid";
    delete invoice.settlingSince;
    invoice.payment = {
      ...receipt,
      settledAt: new Date(now()).toISOString(),
      validAfter: String(authorization.validAfter),
      validBefore: String(authorization.validBefore),
    };
    await store.save(invoice);
    console.log(`[payment] ${invoice.id} paga via ${receipt.via}: ${receipt.transaction}`);
    const paymentResponse = {
      success: true,
      transaction: receipt.transaction,
      network: receipt.network,
      payer: receipt.payer,
    };
    return sendJson(
      res,
      200,
      { ok: true, transaction: receipt.transaction, invoice: publicInvoice(invoice, now()) },
      { [HEADERS.paymentResponse]: encodeHeader(paymentResponse) }
    );
  }

  /**
   * O nonce (= id) já foi usado on-chain? Se a transação que o usou pagou esta cobrança, marca
   * como paga (200). Se usou para outra coisa, a cobrança nunca mais pode ser paga (409).
   * Devolve true se já respondeu; false para seguir o fluxo normal (sem chain, nonce livre ou
   * consulta falhou).
   */
  async function reconcileOnchain(res, invoice, authorization) {
    if (!chain) return false;
    let found;
    try {
      found = await chain.findAuthorizationPayment({
        asset: invoice.asset,
        from: invoice.payer,
        nonce: invoice.id,
        payTo: invoice.payTo,
        amount: invoice.amount,
      });
    } catch (e) {
      console.warn(`[payment] ${invoice.id} consulta on-chain falhou: ${e.message}`);
      return false;
    }
    if (!found.used) return false;
    if (found.matches) {
      await finishPaid(res, invoice, authorization, {
        transaction: found.transaction,
        network: invoice.network,
        payer: invoice.payer,
        via: "onchain",
      });
      return true;
    }
    if (found.transaction) {
      invoice.status = "failed";
      delete invoice.settlingSince;
      invoice.payment = { transaction: found.transaction, reason: "nonce usado em transação que não paga esta cobrança" };
      await store.save(invoice);
      sendJson(res, 409, {
        ok: false,
        error: "nonce_used_elsewhere",
        message: "o nonce desta cobrança foi usado on-chain numa transação que não a paga",
        invoice: publicInvoice(invoice, now()),
      });
      return true;
    }
    sendJson(res, 409, {
      ok: false,
      error: "nonce_already_used",
      message: "o nonce desta cobrança já foi usado on-chain, mas a transação não foi localizada: conferir manualmente",
      invoice: publicInvoice(invoice, now()),
    });
    return true;
  }

  // ---------------------------------------------------------------- GET /health
  // O que está configurado, sem segredos: dá para conferir a Vercel sem abrir o painel.
  async function handleHealth(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      throw new HttpError(405, "method_not_allowed", "use GET");
    }
    sendJson(res, 200, {
      ok: true,
      network: NETWORK,
      token: { address: TOKEN.address, symbol: TOKEN.symbol, name: TOKEN.name, version: TOKEN.version },
      store: store.kind || "?", // "memory" na Vercel = cobranças somem entre instâncias
      facilitator: { kind: facilitator.kind || "?", address: facilitator.address || null },
      merchantKeyConfigured: Boolean(config.merchantApiKey),
      payToConfigured: Boolean(config.payTo),
      notifications: Boolean(notifier.enabled),
      maxTimeoutSeconds: config.maxTimeoutSeconds,
      now: Math.floor(now() / 1000),
    });
  }

  return {
    handleInvoice: withErrors(handleInvoice),
    handlePayment: withErrors(handlePayment),
    handleHealth: withErrors(handleHealth),
  };
}

module.exports = { createApp, paymentIdFrom, LOCK_TTL_SECONDS };
