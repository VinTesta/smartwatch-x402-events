import type { Invoice } from "../invoices/invoice.model";
import type { InvoiceStore } from "./invoice-store";

const clone = <T>(obj: T): T => (obj === null || obj === undefined ? obj : JSON.parse(JSON.stringify(obj)));

export class MemoryInvoiceStore implements InvoiceStore {
  readonly kind = "memory" as const;
  private readonly invoices = new Map<string, Invoice>();
  private readonly byPayer = new Map<string, string[]>(); // payer (minúsculas) -> ids em ordem de criação
  private readonly locks = new Map<string, number>(); // id -> expira em (ms)

  async create(invoice: Invoice): Promise<boolean> {
    if (this.invoices.has(invoice.id)) return false;
    this.invoices.set(invoice.id, clone(invoice));
    const key = invoice.payer.toLowerCase();
    if (!this.byPayer.has(key)) this.byPayer.set(key, []);
    this.byPayer.get(key)!.push(invoice.id);
    return true;
  }

  async get(id: string): Promise<Invoice | null> {
    return clone(this.invoices.get(id) || null);
  }

  async save(invoice: Invoice): Promise<void> {
    this.invoices.set(invoice.id, clone(invoice));
  }

  async listByPayer(payer: string, { max = 100 } = {}): Promise<Invoice[]> {
    const ids = this.byPayer.get(String(payer).toLowerCase()) || [];
    return ids.slice(-max).reverse().map((id) => clone(this.invoices.get(id)!));
  }

  async acquireLock(id: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const until = this.locks.get(id);
    if (until && until > now) return false;
    this.locks.set(id, now + ttlSeconds * 1000);
    return true;
  }

  async releaseLock(id: string): Promise<void> {
    this.locks.delete(id);
  }
}
