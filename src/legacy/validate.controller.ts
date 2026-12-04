import { All, Body, Controller, HttpCode, Logger, Post } from "@nestjs/common";
import { ApiError } from "../common/api-error";
import { SignatureInputError, validateSignature } from "../payments/signature";

/**
 * POST /validate (Fase 2): valida uma assinatura EIP-712 avulsa com o viem. Mantida para reproduzir
 * o E22; o domínio agora é o do USDT (para o USDC da Fase 2, use a tag fase-2).
 * Corpo: { publicKey, transaction, signature }. 200 com { ok, valid, checks, ... }; 400 se malformado.
 */
@Controller("validate")
export class ValidateController {
  private readonly logger = new Logger("validate");

  @Post()
  @HttpCode(200)
  async validate(@Body() body: unknown) {
    try {
      const result = await validateSignature(body);
      this.logger.log(JSON.stringify({ valid: result.valid, checks: result.checks, signer: result.recovered.address }));
      return result;
    } catch (e) {
      if (e instanceof SignatureInputError) throw new ApiError(400, e.message);
      throw e;
    }
  }

  @All()
  notAllowed(): never {
    throw new ApiError(405, "Method not allowed (use POST)");
  }
}
