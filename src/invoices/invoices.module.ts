import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { StoreModule } from "../store/store.module";
import { InvoicesController } from "./invoices.controller";
import { InvoicesService } from "./invoices.service";
import { MerchantKeyGuard } from "./merchant-key.guard";

@Module({
  imports: [StoreModule, NotificationsModule],
  controllers: [InvoicesController],
  providers: [InvoicesService, MerchantKeyGuard],
})
export class InvoicesModule {}
