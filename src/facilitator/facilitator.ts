import type { PaymentPayload, PaymentRequirements } from "../x402/x402";

export interface VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  invalidMessage?: string;
  payer?: string;
}

export interface SettleResponse {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  payer?: string;
  transaction: string;
  network: string;
}

/** Facilitator x402: verifica e liquida (formato do @x402/core 2.32.0). */
export interface Facilitator {
  readonly kind: "local" | "http" | "none";
  readonly address?: string;
  verify(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
}

export class FacilitatorError extends Error {}
