import { Module } from "@nestjs/common";
import { APP_CONFIG, CHAIN_READER } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import { ViemChainReader } from "./chain-reader";

@Module({
  providers: [{ provide: CHAIN_READER, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new ViemChainReader(config.rpcUrl) }],
  exports: [CHAIN_READER],
})
export class ChainModule {}
