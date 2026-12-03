// Servidor local. Na Vercel, as rotas vêm de api/ + vercel.json.
//   GET/POST /invoice · POST /invoice/{id}/payment · POST /validate · POST / (relatórios da Fase 1)
// Cópia do invoice-server/ do repositório x402-smartwatch-signature, mais a rota "/" da Fase 1.
const http = require("node:http");
const phase1 = require("./api/index.js");
const validate = require("./api/validate.js");
const { getDefaultApp } = require("./lib/default-app.js");

const PAYMENT_PATH = /^\/invoice\/([^/]+)\/payment$/;

/** @param {ReturnType<typeof getDefaultApp>} [app] app com dependências injetadas (testes) */
function createServer(app = getDefaultApp()) {
  return http.createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "");
    if (path === "/invoice") return app.handleInvoice(req, res);
    const payment = path.match(PAYMENT_PATH);
    if (payment) return app.handlePayment(req, res, payment[1]);
    if (path === "/validate") return validate(req, res);
    if (path === "/health") return app.handleHealth(req, res);
    return phase1(req, res);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => console.log("Escutando em http://localhost:" + port));
}

module.exports = { createServer };
