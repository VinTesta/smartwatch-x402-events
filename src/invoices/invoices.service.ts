import { Inject, Injectable, Logger } from "@nestjs/common";
import { getAddress } from "viem";
import { ApiError } from "../common/api-error";
import { APP_CONFIG, CLOCK, Clock, INVOICE_STORE, NOTIFIER } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import type { Notifier } from "../notifications/notifier";
import type { InvoiceStore } from "../store/invoice-store";
import { isAddress } from "../token/token";
import { createInvoice, InvoiceInputError, parseCreateInput, publicInvoice, STATUSES } from "./invoice.model";

const LIST_SCAN_MAX = 100;
const LIST_DEFAULT = 10;
const LIST_MAX = 50;

/** Criação e listagem de cobranças. */
@Injectable()
export class InvoicesService {
  private readonly logger = new Logger("invoice");

  constructor(
    @Inject(INVOICE_STORE) private readonly store: InvoiceStore,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock
  ) {}

  /** GET /invoice?payer=0x..[&status=pending][&limit=10] */
  async list(query: { payer?: string; status?: string; limit?: string }) {
    const { payer, status } = query;
    if (!isAddress(payer)) throw new ApiError(400, "invalid_payer", 'parâmetro "payer" obrigatório: endereço 0x + 40 hex');
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
      throw new ApiError(400, "invalid_status", `"status" deve ser um de: ${STATUSES.join(", ")}`);
    }
    const limit = query.limit !== undefined ? Number(query.limit) : LIST_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) {
      throw new ApiError(400, "invalid_limit", `"limit" deve ser inteiro de 1 a ${LIST_MAX}`);
    }
    const nowMs = this.clock.now();
    const invoices = (await this.store.listByPayer(payer, { max: LIST_SCAN_MAX }))
      .map((inv) => publicInvoice(inv, nowMs))
      .filter((inv) => !status || inv.status === status)
      .slice(0, limit);
    return {
      ok: true,
      payer: getAddress(payer.toLowerCase()),
      count: invoices.length,
      // Hora do servidor: o relógio compara com a dele (a janela validBefore sai do relógio).
      now: Math.floor(nowMs / 1000),
      invoices,
    };
  }

  /** POST /invoice (a chave do lojista já foi conferida pelo MerchantKeyGuard). */
  async create(body: unknown) {
    let input;
    try {
      input = parseCreateInput(body, { payTo: this.config.payTo, ttlSeconds: this.config.ttlSeconds });
    } catch (e) {
      if (e instanceof InvoiceInputError) throw new ApiError(400, "invalid_invoice", e.message);
      throw e;
    }
    const invoice = createInvoice(input, { nowMs: this.clock.now(), maxTimeoutSeconds: this.config.maxTimeoutSeconds });
    if (!(await this.store.create(invoice))) throw new ApiError(409, "duplicate_invoice", "cobrança com este id já existe");
    const notification = await this.notifier.invoiceCreated(invoice);
    this.logger.log(`criada ${invoice.id} valor=${invoice.amount} aviso=${notification.sent}`);
    return { ok: true, invoice: publicInvoice(invoice, this.clock.now()), notification };
  }
}
