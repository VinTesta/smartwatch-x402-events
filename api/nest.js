// Única função serverless na Vercel: repassa todas as rotas ao app NestJS compilado em dist/
// (o build da Vercel roda `npm run build` antes). Ver src/serverless.ts e vercel.json.
module.exports = require("../dist/serverless").handler;
