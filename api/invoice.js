// GET /invoice?payer=0x..  lista as cobranças da carteira
// POST /invoice            cria uma cobrança (Authorization: Bearer <MERCHANT_API_KEY>)
// Função serverless na Vercel; o server.js local usa o mesmo app. Detalhes em lib/app.js.
const { getDefaultApp } = require("../lib/default-app.js");

module.exports = (req, res) => getDefaultApp().handleInvoice(req, res);
