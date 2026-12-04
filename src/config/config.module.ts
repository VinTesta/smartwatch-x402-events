import { Global, Module } from "@nestjs/common";
import { APP_CONFIG, CLOCK, Clock } from "../common/tokens";
import { loadConfig } from "./app-config";

/** Configuração e relógio, disponíveis para todos os módulos. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig(process.env) },
    { provide: CLOCK, useValue: { now: () => Date.now() } satisfies Clock },
  ],
  exports: [APP_CONFIG, CLOCK],
})
export class ConfigModule {}
