import type { Invoice } from "../invoices/invoice.model";
import { DISPLAY, formatUnits } from "../invoices/invoice.model";

export interface NotificationResult {
  sent: boolean;
  reason?: string;
}

/** Aviso de cobrança nova. Só um gatilho: quem decide o que assinar é o relógio. */
export interface Notifier {
  readonly enabled: boolean;
  invoiceCreated(invoice: Invoice): Promise<NotificationResult>;
}

/** Texto do aviso: só valor e descrição (sem endereço nem id). */
export function notificationText(invoice: Pick<Invoice, "amount" | "description">): string {
  const value = `${formatUnits(invoice.amount, DISPLAY.decimals)} ${DISPLAY.symbol}`;
  return invoice.description ? `${value} · ${invoice.description}` : value;
}

export class DisabledNotifier implements Notifier {
  readonly enabled = false;
  async invoiceCreated(): Promise<NotificationResult> {
    return { sent: false, reason: "NTFY_TOPIC não configurado" };
  }
}

/**
 * Push pelo ntfy (ntfy.sh por padrão). O app ntfy no celular mostra a notificação e o app Zepp a
 * espelha no relógio. O tópico funciona como senha: nome aleatório longo. Publicação em JSON (POST
 * na raiz), que aceita UTF-8 no título, ao contrário dos headers HTTP.
 */
export class NtfyNotifier implements Notifier {
  readonly enabled = true;
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly topic: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 5000
  ) {
    this.base = String(baseUrl).replace(/\/+$/, "");
  }

  async invoiceCreated(invoice: Invoice): Promise<NotificationResult> {
    try {
      const res = await this.fetchImpl(this.base + "/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: this.topic, title: "Nova cobrança x402", message: notificationText(invoice), tags: ["moneybag"], priority: 4 }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return res.ok ? { sent: true } : { sent: false, reason: "HTTP " + res.status };
    } catch (e: any) {
      return { sent: false, reason: e.message };
    }
  }
}
