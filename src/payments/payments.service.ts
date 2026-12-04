// Pagamento x402 de uma cobrança (recurso protegido):
//   sem PAYMENT-SIGNATURE         -> 402 + PAYMENT-REQUIRED
//   pagamento inválido/divergente -> 402 + motivo (sem chamar o facilitator)
//   válido                        -> trava -> /verify -> /settle -> 200 + PAYMENT-RESPONSE
//   já paga 409 · vencida 410 · inexistente 404 · facilitator fora do ar 502
// Se a liquidação falha ou a resposta se perde, confere na chain se a cobrança foi paga mesmo assim.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ApiError } from "../common/api-error";
import { CHAIN_READER, CLOCK, Clock, FACILITATOR, INVOICE_STORE } from "../common/tokens";
import type { ChainReader } from "../chain/chain-reader";
import type { Facilitator, SettleResponse, VerifyResponse } from "../facilitator/facilitator";
import { effectiveStatus, ID_RE, Invoice, InvoicePayment, publicInvoice, SETTLING_STALE_SECONDS } from "../invoices/invoice.model";
import type { InvoiceStore } from "../store/invoice-store";
import { Authorization, decodeHeader, encodeHeader, HEADERS, PaymentPayload, paymentRequired, paymentRequirements } from "../x402/x402";
import { checkPayment } from "./payment-check";

const LOCK_TTL_SECONDS = SETTLING_STALE_SECONDS;
const NONCE_ALREADY_USED = "invalid_exact_evm_nonce_already_used";

export interface PaymentResult {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

interface Failure {
  error?: string;
  message?: string;
  checks?: Record<string, boolean>;
  facilitator?: VerifyResponse | SettleResponse;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger("payment");

  constructor(
    @Inject(INVOICE_STORE) private readonly store: InvoiceStore,
    @Inject(FACILITATOR) private readonly facilitator: Facilitator,
    @Inject(CHAIN_READER) private readonly chain: ChainReader,
    @Inject(CLOCK) private readonly clock: Clock
  ) {}

  /**
   * @param rawId id da cobrança vindo da URL
   * @param signatureHeader valor do header PAYMENT-SIGNATURE (ou undefined)
   * @param origin origem pública da requisição, para o campo resource do x402
   */
  async pay(rawId: string, signatureHeader: string | undefined, origin: string): Promise<PaymentResult> {
    const id = String(rawId || "").toLowerCase();
    if (!ID_RE.test(id)) throw new ApiError(400, "invalid_id", "id da cobrança inválido: esperado 0x + 64 hex");
    const invoice = await this.store.get(id);
    if (!invoice) throw new ApiError(404, "invoice_not_found", "cobrança não encontrada");

    const nowMs = this.clock.now();
    const nowSec = Math.floor(nowMs / 1000);
    const resourceUrl = `${origin}/invoice/${id}/payment`;
    this.assertPayable(invoice, nowMs);

    if (!signatureHeader) {
      return this.paymentRequired(invoice, resourceUrl, nowSec, {
        message: `pague enviando a autorização assinada no header ${HEADERS.paymentSignature}`,
      });
    }

    let payload: PaymentPayload;
    try {
      payload = decodeHeader(signatureHeader) as unknown as PaymentPayload;
    } catch (e: any) {
      return this.paymentRequired(invoice, resourceUrl, nowSec, { error: "invalid_payment_header", message: e.message });
    }

    const local = await checkPayment(invoice, payload, nowSec);
    if (!local.ok) {
      this.logger.log(`${id} recusado localmente: ${local.error}`);
      return this.paymentRequired(invoice, resourceUrl, nowSec, local);
    }
    const authorization = local.authorization!;

    if (!(await this.store.acquireLock(id, LOCK_TTL_SECONDS))) {
      throw new ApiError(409, "settlement_in_progress", "já existe uma liquidação em andamento para esta cobrança");
    }
    try {
      const current = (await this.store.get(id))!;
      this.assertPayable(current, this.clock.now());
      const requirements = paymentRequirements(current);

      let verify: VerifyResponse;
      try {
        verify = await this.facilitator.verify(payload, requirements);
      } catch (e: any) {
        throw new ApiError(502, "facilitator_unavailable", "o facilitator não respondeu ao /verify: " + e.message);
      }
      if (!verify.isValid) {
        this.logger.log(`${id} recusado pelo facilitator: ${verify.invalidReason}`);
        if (verify.invalidReason === NONCE_ALREADY_USED) {
          const reconciled = await this.reconcileOnchain(current, authorization);
          if (reconciled) return reconciled;
        }
        return this.paymentRequired(current, resourceUrl, nowSec, {
          error: verify.invalidReason || "facilitator_rejected",
          message: verify.invalidMessage || "o facilitator recusou o pagamento",
          checks: local.checks,
          facilitator: verify,
        });
      }

      current.status = "settling";
      current.settlingSince = new Date(this.clock.now()).toISOString();
      await this.store.save(current);

      let settle: SettleResponse | null = null;
      let settleError: Error | null = null;
      try {
        settle = await this.facilitator.settle(payload, requirements);
      } catch (e: any) {
        settleError = e;
      }
      if (settle && settle.success) {
        return this.finishPaid(current, authorization, {
          transaction: settle.transaction,
          network: settle.network || current.network,
          payer: settle.payer || authorization.from,
          via: "facilitator",
        });
      }

      // A liquidação falhou ou a resposta se perdeu: a transferência pode ter acontecido mesmo assim.
      const reconciled = await this.reconcileOnchain(current, authorization);
      if (reconciled) return reconciled;

      current.status = "pending";
      delete current.settlingSince;
      await this.store.save(current);
      if (settleError) {
        throw new ApiError(502, "facilitator_unavailable", "o facilitator não respondeu ao /settle: " + settleError.message);
      }
      this.logger.log(`${id} liquidação falhou: ${settle!.errorReason}`);
      return this.paymentRequired(current, resourceUrl, nowSec, {
        error: settle!.errorReason || "settle_failed",
        message: settle!.errorMessage || "a liquidação falhou",
        checks: local.checks,
        facilitator: settle!,
      });
    } finally {
      await this.store.releaseLock(id).catch((e: Error) => this.logger.warn(`falha ao liberar a trava: ${e.message}`));
    }
  }

  private assertPayable(invoice: Invoice, nowMs: number): void {
    const status = effectiveStatus(invoice, nowMs);
    const extra = () => ({ invoice: publicInvoice(invoice, nowMs) });
    if (status === "paid") throw new ApiError(409, "already_paid", "esta cobrança já foi paga", extra());
    if (status === "failed") throw new ApiError(409, "invoice_failed", "esta cobrança não pode mais ser paga", extra());
    if (status === "expired") throw new ApiError(410, "invoice_expired", "esta cobrança venceu", extra());
  }

  private paymentRequired(invoice: Invoice, resourceUrl: string, nowSec: number, failure: Failure): PaymentResult {
    const required = paymentRequired(invoice, resourceUrl, failure.error);
    return {
      status: 402,
      body: {
        ok: false,
        ...required,
        error: failure.error || "payment_required",
        message: failure.message,
        checks: failure.checks,
        facilitator: failure.facilitator,
        now: nowSec,
      },
      headers: { [HEADERS.paymentRequired]: encodeHeader(required) },
    };
  }

  private async finishPaid(invoice: Invoice, authorization: Authorization, receipt: InvoicePayment): Promise<PaymentResult> {
    invoice.status = "paid";
    delete invoice.settlingSince;
    invoice.payment = {
      ...receipt,
      settledAt: new Date(this.clock.now()).toISOString(),
      validAfter: String(authorization.validAfter),
      validBefore: String(authorization.validBefore),
    };
    await this.store.save(invoice);
    this.logger.log(`${invoice.id} paga via ${receipt.via}: ${receipt.transaction}`);
    const paymentResponse = { success: true, transaction: receipt.transaction, network: receipt.network, payer: receipt.payer };
    return {
      status: 200,
      body: { ok: true, transaction: receipt.transaction, invoice: publicInvoice(invoice, this.clock.now()) },
      headers: { [HEADERS.paymentResponse]: encodeHeader(paymentResponse) },
    };
  }

  /**
   * O nonce (= id) já foi usado on-chain? Se a transação pagou esta cobrança, marca como paga
   * (200). Se usou o nonce para outra coisa, a cobrança nunca mais pode ser paga (409).
   * null = seguir o fluxo normal (nonce livre ou consulta falhou).
   */
  private async reconcileOnchain(invoice: Invoice, authorization: Authorization): Promise<PaymentResult | null> {
    let found;
    try {
      found = await this.chain.findAuthorizationPayment({
        asset: invoice.asset,
        from: invoice.payer,
        nonce: invoice.id,
        payTo: invoice.payTo,
        amount: invoice.amount,
      });
    } catch (e: any) {
      this.logger.warn(`${invoice.id} consulta on-chain falhou: ${e.message}`);
      return null;
    }
    if (!found.used) return null;
    if (found.matches) {
      return this.finishPaid(invoice, authorization, {
        transaction: found.transaction || null,
        network: invoice.network,
        payer: invoice.payer,
        via: "onchain",
      });
    }
    if (found.transaction) {
      invoice.status = "failed";
      delete invoice.settlingSince;
      invoice.payment = { transaction: found.transaction, reason: "nonce usado em transação que não paga esta cobrança" };
      await this.store.save(invoice);
      return {
        status: 409,
        body: {
          ok: false,
          error: "nonce_used_elsewhere",
          message: "o nonce desta cobrança foi usado on-chain numa transação que não a paga",
          invoice: publicInvoice(invoice, this.clock.now()),
        },
        headers: {},
      };
    }
    return {
      status: 409,
      body: {
        ok: false,
        error: "nonce_already_used",
        message: "o nonce desta cobrança já foi usado on-chain, mas a transação não foi localizada: conferir manualmente",
        invoice: publicInvoice(invoice, this.clock.now()),
      },
      headers: {},
    };
  }
}
