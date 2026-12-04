// Servidor local: npm start (lê o .env da raiz do repositório). Na Vercel o ponto de entrada é
// api/index.js -> dist/serverless.js.
import { createNestApp } from "./bootstrap";

async function main(): Promise<void> {
  const app = await createNestApp();
  const port = Number(process.env.PORT) || 3000;
  await app.listen(port);
  console.log("invoice-server (NestJS) em http://localhost:" + port);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
