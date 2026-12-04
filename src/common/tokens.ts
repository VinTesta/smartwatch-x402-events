// Tokens de injeção. Todas as dependências são injetadas por token explícito (@Inject), sem depender
// da metadata de tipos do TypeScript: o mesmo código funciona com tsc, esbuild ou o build da Vercel.
export const APP_CONFIG = Symbol("APP_CONFIG");
export const CLOCK = Symbol("CLOCK");
export const INVOICE_STORE = Symbol("INVOICE_STORE");
export const FACILITATOR = Symbol("FACILITATOR");
export const CHAIN_READER = Symbol("CHAIN_READER");
export const NOTIFIER = Symbol("NOTIFIER");

/** Relógio injetável (os testes trocam). */
export interface Clock {
  now(): number;
}
