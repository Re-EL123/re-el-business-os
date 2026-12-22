import { Hono } from 'hono';
import type { AppEnv } from './core/http';
import { apiErrorHandler, corsMiddleware, notFoundHandler, requestIdMiddleware, requestLoggerMiddleware, securityHeadersMiddleware } from './core/http';
import { mountAuthRoutes } from './routes/auth';
import { createCrmRouter } from './routes/crm';
import { createSalesRouter } from './routes/sales';
import { createOutreachRouter } from './routes/outreach';
import { createMarketingRouter } from './routes/marketing';
import { createProjectsRouter } from './routes/projects';
import { createOperationsRouter } from './routes/operations';
import { createFinanceRouter } from './routes/finance';
import { createCommunicationsRouter } from './routes/communications';
import { createDocumentsRouter } from './routes/documents';
import { createHrRouter } from './routes/hr';
import { createKnowledgeRouter } from './routes/knowledge';
import { createAiRouter } from './routes/ai';
import { createAutomationRouter } from './routes/automation';
import { createSystemRouter, publicHealthHandler } from './routes/system';

/**
 * Local development API server. Mounts every module under several prefixes so the
 * same router works for `/api/v1/<module>`, `/api/<module>`, `/v1/<module>` and `/<module>`.
 * On Vercel each module is served by its function (see server/functions/apps.ts).
 */
export function createDevApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requestIdMiddleware());
  app.use('*', corsMiddleware);
  app.onError(apiErrorHandler);
  app.use('*', requestLoggerMiddleware);
  app.use('*', securityHeadersMiddleware);

  app.get('/health', publicHealthHandler);
  app.get('/api/health', publicHealthHandler);
  app.get('/api/v1/health', publicHealthHandler);

  const authRouter = new Hono<AppEnv>();
  mountAuthRoutes(authRouter);

  const modules: Record<string, Hono<AppEnv>> = {
    auth: authRouter,
    crm: createCrmRouter(),
    sales: createSalesRouter(),
    outreach: createOutreachRouter(),
    marketing: createMarketingRouter(),
    projects: createProjectsRouter(),
    operations: createOperationsRouter(),
    finance: createFinanceRouter(),
    communications: createCommunicationsRouter(),
    ai: createAiRouter(),
    automation: createAutomationRouter(),
    system: createSystemRouter(),
  };

  for (const prefix of ['/api/v1', '/api', '/v1', '']) {
    for (const [key, router] of Object.entries(modules)) {
      app.route(`${prefix}/${key}`, router);
    }
  }

  // documents, hr and knowledge are served by the system function on Vercel.
  const documents = createDocumentsRouter();
  const hr = createHrRouter();
  const knowledge = createKnowledgeRouter();
  for (const prefix of ['/api/v1', '/api', '/v1']) {
    app.route(`${prefix}/documents`, documents);
    app.route(`${prefix}/hr`, hr);
    app.route(`${prefix}/knowledge`, knowledge);
  }

  app.notFound(notFoundHandler);
  return app;
}
