// GET /invoice: devolve o corpo da cobrança que o relógio vai assinar.
// Funciona como função serverless na Vercel e pelo server.js local.
//
// Variáveis de ambiente (opcionais):
//   PAYER_ADDRESS  endereço da carteira do relógio (campo "from")
//   PAY_TO         endereço que recebe (campo "to")
//   INVOICE_VALUE  valor em unidades mínimas de USDC (6 casas). Padrão: 10000 = 0.01 USDC
//   INVOICE_TTL    validade em segundos. Padrão: 300
// Query string: ?from=0x... sobrescreve PAYER_ADDRESS.
const { buildInvoice } = require("../lib/invoice.js");

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

module.exports = (req, res) => {
  if (req.method !== "GET") {
    return sendJson(res, 405, { ok: false, error: "Method not allowed" });
  }

  const query = new URL(req.url, "http://localhost").searchParams;
  const invoice = buildInvoice({
    from: query.get("from") || process.env.PAYER_ADDRESS,
    payTo: process.env.PAY_TO,
    value: process.env.INVOICE_VALUE,
    ttlSeconds: Number(process.env.INVOICE_TTL) || undefined,
  });

  console.log("[invoice] " + new Date().toISOString() + " " + JSON.stringify(invoice));
  sendJson(res, 200, invoice);
};
