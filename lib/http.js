// Utilitários HTTP comuns às rotas. Funcionam na Vercel (req.body já parseado, req.query) e no
// server.js local (http.IncomingMessage puro).

const MAX_BODY_BYTES = 16 * 1024;

/** Erro com status HTTP: o wrapper das rotas responde { ok: false, error, message }. */
class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} error código curto (snake_case)
   * @param {string} [message] explicação para humanos
   * @param {object} [extra] campos adicionais no corpo
   */
  constructor(status, error, message, extra) {
    super(message || error);
    this.status = status;
    this.error = error;
    this.extra = extra || {};
  }
}

function sendJson(res, status, obj, headers) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers || {})) res.setHeader(name, value);
  res.end(JSON.stringify(obj));
}

function getHeader(req, name) {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** URL absoluta da requisição (para o campo resource do x402). */
function requestUrl(req) {
  const proto = String(getHeader(req, "x-forwarded-proto") || "http").split(",")[0].trim();
  const host = getHeader(req, "x-forwarded-host") || getHeader(req, "host") || "localhost";
  return new URL(req.url || "/", `${proto}://${host}`);
}

function readJsonBody(req) {
  // Na Vercel o corpo JSON já vem parseado em req.body.
  if (req.body !== undefined) {
    if (typeof req.body !== "string") return Promise.resolve(req.body);
    try {
      return Promise.resolve(req.body ? JSON.parse(req.body) : null);
    } catch (e) {
      return Promise.reject(new HttpError(400, "invalid_json", "corpo não é JSON válido"));
    }
  }
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) reject(new HttpError(413, "body_too_large", "corpo grande demais"));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : null);
      } catch (e) {
        reject(new HttpError(400, "invalid_json", "corpo não é JSON válido"));
      }
    });
    req.on("error", reject);
  });
}

/** Envolve um handler: HttpError vira resposta JSON; qualquer outro erro vira 500. */
function withErrors(handler) {
  return async (req, res, ...rest) => {
    try {
      await handler(req, res, ...rest);
    } catch (e) {
      if (e instanceof HttpError) {
        return sendJson(res, e.status, { ok: false, error: e.error, message: e.message, ...e.extra });
      }
      console.error("[http] erro inesperado", e);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "internal_error", message: "erro interno" });
    }
  };
}

module.exports = { HttpError, sendJson, getHeader, requestUrl, readJsonBody, withErrors };
