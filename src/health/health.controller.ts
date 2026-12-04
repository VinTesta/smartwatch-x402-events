import { All, Controller, Get, Inject, Res } from "@nestjs/common";
import type { Response } from "express";
import { ApiError } from "../common/api-error";
import { APP_CONFIG, CLOCK, Clock, FACILITATOR, INVOICE_STORE, NOTIFIER } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import type { Facilitator } from "../facilitator/facilitator";
import type { Notifier } from "../notifications/notifier";
import type { InvoiceStore } from "../store/invoice-store";
import { TOKEN } from "../token/token";
import { NETWORK } from "../x402/x402";

/** GET /health: o que está configurado, sem segredos. "store": "memory" na Vercel = cobranças somem. */
@Controller("health")
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(INVOICE_STORE) private readonly store: InvoiceStore,
    @Inject(FACILITATOR) private readonly facilitator: Facilitator,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(CLOCK) private readonly clock: Clock
  ) {}

  @Get()
  health() {
    return {
      ok: true,
      network: NETWORK,
      token: { address: TOKEN.address, symbol: TOKEN.symbol, name: TOKEN.name, version: TOKEN.version },
      store: this.store.kind,
      facilitator: { kind: this.facilitator.kind, address: this.facilitator.address || null },
      merchantKeyConfigured: Boolean(this.config.merchantApiKey),
      payToConfigured: Boolean(this.config.payTo),
      notifications: this.notifier.enabled,
      maxTimeoutSeconds: this.config.maxTimeoutSeconds,
      now: Math.floor(this.clock.now() / 1000),
    };
  }

  @All()
  notAllowed(@Res({ passthrough: true }) res: Response): never {
    res.setHeader("Allow", "GET");
    throw new ApiError(405, "method_not_allowed", "use GET");
  }
}
