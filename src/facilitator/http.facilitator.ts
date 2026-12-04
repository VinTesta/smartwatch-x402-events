// Facilitator externo por HTTP (POST /verify e /settle), sem dependências. Mesmo formato do
// HTTPFacilitatorClient do @x402/core 2.32.0: corpo { x402Version, paymentPayload, paymentRequirements }.
// Facilitators recusam com status != 200, mas com o mesmo JSON: isso é resposta, não erro.
import { Facilitator, FacilitatorError, SettleResponse, VerifyResponse } from "./facilitator";
import type { PaymentPayload, PaymentRequirements } from "../x402/x402";

export class HttpFacilitator implements Facilitator {
  readonly kind = "http" as const;
  readonly url: string;

  constructor(url: string, private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 45000) {
    this.url = String(url).replace(/\/+$/, "");
  }

  private async post(path: string, paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<any> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ x402Version: paymentPayload.x402Version, paymentPayload, paymentRequirements }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e: any) {
      throw new FacilitatorError(`${path}: ${e.message}`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new FacilitatorError(`${path} HTTP ${res.status}: resposta não é JSON (${text.slice(0, 200)})`);
    }
  }

  async verify(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse> {
    const data = await this.post("/verify", paymentPayload, requirements);
    if (typeof data.isValid !== "boolean") throw new FacilitatorError("/verify: resposta sem isValid");
    return data;
  }

  async settle(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> {
    const data = await this.post("/settle", paymentPayload, requirements);
    if (typeof data.success !== "boolean") throw new FacilitatorError("/settle: resposta sem success");
    return data;
  }
}

/** Sem facilitator configurado: os pagamentos respondem 502 com a explicação. */
export class MissingFacilitator implements Facilitator {
  readonly kind = "none" as const;
  async verify(): Promise<VerifyResponse> {
    throw new FacilitatorError("nenhum facilitator configurado (defina FACILITATOR_PRIVATE_KEY no servidor)");
  }
  async settle(): Promise<SettleResponse> {
    throw new FacilitatorError("nenhum facilitator configurado (defina FACILITATOR_PRIVATE_KEY no servidor)");
  }
}
