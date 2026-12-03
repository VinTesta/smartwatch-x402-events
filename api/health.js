// GET /health: configuração do servidor, sem segredos (store, facilitator, chave do lojista,
// avisos). Detalhes em lib/app.js.
const { getDefaultApp } = require("../lib/default-app.js");

module.exports = (req, res) => getDefaultApp().handleHealth(req, res);
