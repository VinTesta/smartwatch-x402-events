import { Module } from "@nestjs/common";
import { APP_CONFIG, NOTIFIER } from "../common/tokens";
import type { AppConfig } from "../config/app-config";
import { DisabledNotifier, Notifier, NtfyNotifier } from "./notifier";

export function notifierFromConfig(config: AppConfig): Notifier {
  return config.ntfyTopic ? new NtfyNotifier(config.ntfyUrl, config.ntfyTopic) : new DisabledNotifier();
}

@Module({
  providers: [{ provide: NOTIFIER, inject: [APP_CONFIG], useFactory: notifierFromConfig }],
  exports: [NOTIFIER],
})
export class NotificationsModule {}
