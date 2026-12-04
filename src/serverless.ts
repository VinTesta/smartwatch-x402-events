// Ponto de entrada na Vercel: uma função serverless (api/index.js) que repassa toda requisição ao
// app Nest. O app é criado uma vez por instância e reaproveitado nas invocações seguintes.
import express, { Express, Request, Response } from "express";
import { createNestApp } from "./bootstrap";

let ready: Promise<Express> | null = null;

async function init(): Promise<Express> {
  const server = express();
  const app = await createNestApp(server);
  await app.init();
  return server;
}

/**
 * O vercel.json reescreve toda rota para /api/nest?__path=<caminho original>. Se a função receber o
 * caminho de destino em vez do original, restaura o original para o roteamento do Nest; se já vier o
 * original, não mexe. Funciona nos dois comportamentos da plataforma.
 */
export function restoreOriginalUrl(req: { url?: string }): void {
  const url = new URL(req.url || "/", "http://localhost");
  const original = url.searchParams.get("__path");
  url.searchParams.delete("__path");
  if (!url.pathname.startsWith("/api/nest")) {
    if (original !== null) req.url = url.pathname + (url.search || "");
    return;
  }
  const query = url.searchParams.toString();
  req.url = "/" + String(original || "").replace(/^\/+/, "") + (query ? "?" + query : "");
}

export async function handler(req: Request, res: Response): Promise<void> {
  restoreOriginalUrl(req);
  if (!ready) {
    ready = init().catch((e) => {
      ready = null; // tenta de novo na próxima invocação
      throw e;
    });
  }
  const server = await ready;
  server(req, res);
}
