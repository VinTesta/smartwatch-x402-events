import { Module } from "@nestjs/common";
import { APP_CONFIG, FACILITATOR } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import type { Facilitator } from "./facilitator";
import { HttpFacilitator, MissingFacilitator } from "./http.facilitator";
import { LocalFacilitator } from "./local.facilitator";

/**
 * Em ordem de preferência:
 *   FACILITATOR_PRIVATE_KEY -> próprio, dentro do servidor (paga o gás; precisa de ETH na Sepolia)
 *   FACILITATOR_URL         -> externo por HTTP
 *   nenhum                  -> pagamentos respondem 502
 */
export function facilitatorFromConfig(config: AppConfig): Facilitator {
  if (config.facilitatorPrivateKey) return new LocalFacilitator(config.facilitatorPrivateKey, config.rpcUrl);
  if (config.facilitatorUrl) return new HttpFacilitator(config.facilitatorUrl);
  return new MissingFacilitator();
}

@Module({
  providers: [{ provide: FACILITATOR, inject: [APP_CONFIG], useFactory: facilitatorFromConfig }],
  exports: [FACILITATOR],
})
export class FacilitatorModule {}
