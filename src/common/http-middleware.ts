import type { NextFunction, Request, Response } from "express";

const MAX_BODY_BYTES = 16 * 1024;

/** Nenhuma resposta da API pode ser cacheada (cobranças e pagamentos mudam). */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  next();
}

/**
 * Corpo JSON. Na Vercel o req.body já chega parseado (helpers da plataforma); no servidor local,
 * lê e parseia aqui. Responde 400/413 no formato da API em vez do HTML padrão do Express.
 */
export function jsonBody(req: Request, res: Response, next: NextFunction): void {
  if (req.body !== undefined || req.method === "GET" || req.method === "HEAD") return next();
  let raw = "";
  let tooLarge = false;
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) tooLarge = true;
  });
  req.on("end", () => {
    if (tooLarge) {
      res.status(413).json({ ok: false, error: "body_too_large", message: "corpo grande demais" });
      return;
    }
    try {
      req.body = raw ? JSON.parse(raw) : undefined;
    } catch {
      res.status(400).json({ ok: false, error: "invalid_json", message: "corpo não é JSON válido" });
      return;
    }
    next();
  });
  req.on("error", next);
}

/** Origem pública da requisição (para o campo resource do x402), respeitando o proxy da Vercel. */
export function requestOrigin(req: Request): string {
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost");
  return `${proto}://${host}`;
}
