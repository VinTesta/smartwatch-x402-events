import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import type { Response } from "express";
import { ApiError } from "./api-error";

/** Todo erro vira JSON { ok: false, error, message }. Rotas inexistentes: 404 not_found. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger("http");

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    if (exception instanceof ApiError) {
      for (const [name, value] of Object.entries(exception.headers)) res.setHeader(name, value);
      res.status(exception.status).json({ ok: false, error: exception.error, message: exception.message, ...exception.extra });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const error = status === 404 ? "not_found" : status === 405 ? "method_not_allowed" : "http_error";
      const message = status === 404 ? "rota não encontrada" : exception.message;
      res.status(status).json({ ok: false, error, message });
      return;
    }
    this.logger.error("erro inesperado", exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ ok: false, error: "internal_error", message: "erro interno" });
  }
}
