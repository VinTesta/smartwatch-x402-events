// Cliente HTTP do facilitator x402 (POST /verify e /settle), sem dependências.
// Mesmo formato do HTTPFacilitatorClient do @x402/core 2.32.0:
//   corpo { x402Version, paymentPayload, paymentRequirements }
//   /verify -> { isValid, invalidReason?, invalidMessage?, payer? }
//   /settle -> { success, errorReason?, errorMessage?, payer?, transaction, network }
// O facilitator público (testnet) responde com status != 200 quando recusa, mas com o mesmo JSON.

const DEFAULT_FACILITATOR_URL = "https://x402.org/facilitator";

class FacilitatorError extends Error {}

function createFacilitatorClient({ url = DEFAULT_FACILITATOR_URL, fetchImpl = fetch, timeoutMs = 45000 } = {}) {
  const base = String(url).replace(/\/+$/, "");

  async function post(path, paymentPayload, paymentRequirements) {
    let res;
    try {
      res = await fetchImpl(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ x402Version: paymentPayload.x402Version, paymentPayload, paymentRequirements }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new FacilitatorError(`${path}: ${e.message}`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new FacilitatorError(`${path} HTTP ${res.status}: resposta não é JSON (${text.slice(0, 200)})`);
    }
  }

  return {
    kind: "http",
    url: base,
    async verify(paymentPayload, paymentRequirements) {
      const data = await post("/verify", paymentPayload, paymentRequirements);
      if (typeof data.isValid !== "boolean") throw new FacilitatorError("/verify: resposta sem isValid");
      return data;
    },
    async settle(paymentPayload, paymentRequirements) {
      const data = await post("/settle", paymentPayload, paymentRequirements);
      if (typeof data.success !== "boolean") throw new FacilitatorError("/settle: resposta sem success");
      return data;
    },
  };
}

module.exports = { DEFAULT_FACILITATOR_URL, FacilitatorError, createFacilitatorClient };
