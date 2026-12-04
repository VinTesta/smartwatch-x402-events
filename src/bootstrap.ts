import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import type { Express } from "express";
import { AppModule } from "./app.module";
import { ApiExceptionFilter } from "./common/api-exception.filter";
import { jsonBody, noStore } from "./common/http-middleware";

/** Middlewares e filtro comuns (servidor local, Vercel e testes). */
export function configureApp(app: INestApplication): INestApplication {
  app.use(noStore);
  app.use(jsonBody);
  app.useGlobalFilters(new ApiExceptionFilter());
  return app;
}

/** Cria o app Nest; com `server`, sobre uma instância Express existente (Vercel). */
export async function createNestApp(server?: Express): Promise<INestApplication> {
  const options = { bodyParser: false, logger: ["error", "warn", "log"] as ("error" | "warn" | "log")[] };
  const app = server ? await NestFactory.create(AppModule, new ExpressAdapter(server), options) : await NestFactory.create(AppModule, options);
  return configureApp(app);
}
