import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { ApiError } from "../common/api-error";
import { APP_CONFIG } from "../common/tokens";
import type { AppConfig } from "../config/app-config";

function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Só o lojista cria cobranças: exige Authorization: Bearer <MERCHANT_API_KEY>. Sem a chave
 * configurada no servidor, recusa tudo (503, falha fechada).
 */
@Injectable()
export class MerchantKeyGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.config.merchantApiKey) {
      throw new ApiError(503, "merchant_key_not_configured", "configure MERCHANT_API_KEY no servidor para criar cobranças");
    }
    const req = context.switchToHttp().getRequest<Request>();
    if (!safeEqual(String(req.headers.authorization || ""), `Bearer ${this.config.merchantApiKey}`)) {
      throw new ApiError(401, "unauthorized", "envie Authorization: Bearer <MERCHANT_API_KEY>");
    }
    return true;
  }
}
