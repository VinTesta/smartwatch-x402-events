import { Module } from "@nestjs/common";
import { FacilitatorModule } from "../facilitator/facilitator.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { StoreModule } from "../store/store.module";
import { HealthController } from "./health.controller";

@Module({
  imports: [StoreModule, FacilitatorModule, NotificationsModule],
  controllers: [HealthController],
})
export class HealthModule {}
