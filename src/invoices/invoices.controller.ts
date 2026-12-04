import { All, Body, Controller, Get, HttpCode, Inject, Post, Query, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { ApiError } from "../common/api-error";
import { InvoicesService } from "./invoices.service";
import { MerchantKeyGuard } from "./merchant-key.guard";

function first(value: unknown): string | undefined {
  return Array.isArray(value) ? value[0] : typeof value === "string" ? value : undefined;
}

/**
 *   GET  /invoice?payer=0x..[&status=pending][&limit=10]  cobranças da carteira (mais nova primeiro)
 *   POST /invoice                                         cria (Authorization: Bearer <MERCHANT_API_KEY>)
 */
@Controller("invoice")
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly invoices: InvoicesService) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.invoices.list({ payer: first(query.payer), status: first(query.status), limit: first(query.limit) });
  }

  @Post()
  @HttpCode(201)
  @UseGuards(MerchantKeyGuard)
  create(@Body() body: unknown) {
    return this.invoices.create(body);
  }

  @All()
  notAllowed(@Res({ passthrough: true }) res: Response): never {
    res.setHeader("Allow", "GET, POST");
    throw new ApiError(405, "method_not_allowed", "use GET (listar) ou POST (criar)");
  }
}
