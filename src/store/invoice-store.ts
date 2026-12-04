import type { Invoice } from "../invoices/invoice.model";

/**
 * Persistência das cobranças. Implementações: memória (local e testes) e Upstash Redis (Vercel,
 * onde cada função é sem estado: sem Upstash as cobranças somem entre instâncias).
 */
export interface InvoiceStore {
  readonly kind: "memory" | "upstash";
  /** Grava se o id ainda não existe. */
  create(invoice: Invoice): Promise<boolean>;
  get(id: string): Promise<Invoice | null>;
  /** Sobrescreve (chamar só com a trava da cobrança). */
  save(invoice: Invoice): Promise<void>;
  /** Cobranças do pagador, mais nova primeiro. */
  listByPayer(payer: string, opts?: { max?: number }): Promise<Invoice[]>;
  /** Trava da liquidação (expira sozinha). */
  acquireLock(id: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(id: string): Promise<void>;
}
