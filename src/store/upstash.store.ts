import type { Invoice } from "../invoices/invoice.model";
import type { InvoiceStore } from "./invoice-store";

/**
 * Upstash Redis pela API REST (sem dependência): POST <url> com o comando em JSON, ex.
 * ["SET", "chave", "valor", "NX"] -> { result }. Chaves:
 *   <prefix>inv:<id>      JSON da cobrança
 *   <prefix>payer:<addr>  sorted set (score = createdAt) com os ids do pagador
 *   <prefix>lock:<id>     trava da liquidação (SET NX EX)
 */
export class UpstashInvoiceStore implements InvoiceStore {
  readonly kind = "upstash" as const;
  private readonly base: string;

  constructor(
    url: string,
    private readonly token: string,
    private readonly prefix = "x402:",
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.base = String(url).replace(/\/+$/, "");
  }

  private async cmd(...args: (string | number)[]): Promise<any> {
    const res = await this.fetchImpl(this.base, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args.map(String)),
    });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      // resposta não JSON: tratada abaixo
    }
    if (!res.ok || !data || data.error) throw new Error("Upstash: " + ((data && data.error) || "HTTP " + res.status));
    return data.result;
  }

  private invKey = (id: string) => `${this.prefix}inv:${id}`;
  private payerKey = (payer: string) => `${this.prefix}payer:${String(payer).toLowerCase()}`;
  private lockKey = (id: string) => `${this.prefix}lock:${id}`;

  async create(invoice: Invoice): Promise<boolean> {
    const ok = await this.cmd("SET", this.invKey(invoice.id), JSON.stringify(invoice), "NX");
    if (ok !== "OK") return false;
    // Não é atômico com o SET: se falhar aqui, a cobrança existe mas não aparece na lista.
    await this.cmd("ZADD", this.payerKey(invoice.payer), Math.floor(Date.parse(invoice.createdAt) / 1000), invoice.id);
    return true;
  }

  async get(id: string): Promise<Invoice | null> {
    const raw = await this.cmd("GET", this.invKey(id));
    return raw ? JSON.parse(raw) : null;
  }

  async save(invoice: Invoice): Promise<void> {
    await this.cmd("SET", this.invKey(invoice.id), JSON.stringify(invoice));
  }

  async listByPayer(payer: string, { max = 100 } = {}): Promise<Invoice[]> {
    const ids: string[] = await this.cmd("ZREVRANGE", this.payerKey(payer), 0, max - 1);
    if (!ids || !ids.length) return [];
    const raws: (string | null)[] = await this.cmd("MGET", ...ids.map(this.invKey));
    return raws.filter((r): r is string => Boolean(r)).map((r) => JSON.parse(r));
  }

  async acquireLock(id: string, ttlSeconds: number): Promise<boolean> {
    return (await this.cmd("SET", this.lockKey(id), "1", "NX", "EX", ttlSeconds)) === "OK";
  }

  async releaseLock(id: string): Promise<void> {
    await this.cmd("DEL", this.lockKey(id));
  }
}
