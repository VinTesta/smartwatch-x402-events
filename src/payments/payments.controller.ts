import { All, Controller, Inject, Param, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { ApiError } from "../common/api-error";
import { requestOrigin } from "../common/http-middleware";
import { HEADERS } from "../x402/x402";
import { PaymentsService } from "./payments.service";

/** POST /invoice/{id}/payment: recurso protegido x402 v2 (aceita barra no fim). */
@Controller("invoice/:id/payment")
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Post()
  async pay(@Param("id") id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const header = req.headers[HEADERS.paymentSignature.toLowerCase()];
    const result = await this.payments.pay(id, Array.isArray(header) ? header[0] : header, requestOrigin(req));
    for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
    res.status(result.status).json(result.body);
  }

  @All()
  notAllowed(@Res({ passthrough: true }) res: Response): never {
    res.setHeader("Allow", "POST");
    throw new ApiError(405, "method_not_allowed", "use POST");
  }
}
