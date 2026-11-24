// Servidor local. Na Vercel são usadas as funções de api/ diretamente (rotas em vercel.json).
const http = require("http");
const handler = require("./api/index.js");
const invoice = require("./api/invoice.js");
const validate = require("./api/validate.js");

const PORT = process.env.PORT || 3000;

http
  .createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "");
    if (path === "/invoice") return invoice(req, res);
    if (path === "/validate") return validate(req, res);
    return handler(req, res);
  })
  .listen(PORT, () => console.log(`Escutando em http://localhost:${PORT}`));
