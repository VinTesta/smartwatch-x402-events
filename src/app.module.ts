import { Module } from "@nestjs/common";
import { ConfigModule } from "./config/config.module";
import { HealthModule } from "./health/health.module";
import { InvoicesModule } from "./invoices/invoices.module";
import { LegacyModule } from "./legacy/legacy.module";
import { PaymentsModule } from "./payments/payments.module";

/**
 * Rotas por módulo:
 *   InvoicesModule  GET/POST /invoice
 *   PaymentsModule  POST /invoice/{id}/payment (x402)
 *   HealthModule    GET /health
 *   LegacyModule    POST /validate (Fase 2)
 * Infraestrutura (importada pelos módulos acima): Store, Facilitator, Chain, Notifications; Config é global.
 */
@Module({
  imports: [ConfigModule, InvoicesModule, PaymentsModule, HealthModule, LegacyModule],
})
export class AppModule {}
