import { Module } from "@nestjs/common";
import { ChainModule } from "../chain/chain.module";
import { FacilitatorModule } from "../facilitator/facilitator.module";
import { StoreModule } from "../store/store.module";
import { PaymentsController } from "./payments.controller";
import { PaymentsService } from "./payments.service";

@Module({
  imports: [StoreModule, FacilitatorModule, ChainModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
