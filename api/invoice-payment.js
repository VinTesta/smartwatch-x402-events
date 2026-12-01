// POST /invoice/{id}/payment: recurso protegido x402 (o vercel.json reescreve para
// /api/invoice-payment?id={id}). Detalhes em lib/app.js.
const { getDefaultApp } = require("../lib/default-app.js");
const { paymentIdFrom } = require("../lib/app.js");

module.exports = (req, res) => getDefaultApp().handlePayment(req, res, paymentIdFrom(req));
