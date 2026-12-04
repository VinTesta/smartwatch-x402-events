// Erro de negócio com status HTTP. O ApiExceptionFilter responde { ok: false, error, message, ...extra }:
// o mesmo formato de antes da migração para NestJS (o relógio e o Side Service dependem dele).
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message?: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {}
  ) {
    super(message || error);
  }
}
