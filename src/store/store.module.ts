import { Logger, Module } from "@nestjs/common";
import { APP_CONFIG, INVOICE_STORE } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import { MemoryInvoiceStore } from "./memory.store";
import { UpstashInvoiceStore } from "./upstash.store";
import type { InvoiceStore } from "./invoice-store";

/** Upstash se houver credenciais; senão memória (com aviso na Vercel, onde a memória não persiste). */
export function storeFromConfig(config: AppConfig): InvoiceStore {
  if (config.upstash) return new UpstashInvoiceStore(config.upstash.url, config.upstash.token, config.upstash.prefix);
  if (config.isVercel) {
    new Logger("store").warn("sem credenciais do Upstash: usando memória, que NÃO persiste entre invocações na Vercel");
  }
  return new MemoryInvoiceStore();
}

@Module({
  providers: [{ provide: INVOICE_STORE, inject: [APP_CONFIG], useFactory: storeFromConfig }],
  exports: [INVOICE_STORE],
})
export class StoreModule {}
