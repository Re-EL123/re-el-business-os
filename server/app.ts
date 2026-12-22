import { Hono } from 'hono';
import type { AppEnv } from './core/http.js';
import { apiErrorHandler, corsMiddleware, notFoundHandler, requestIdMiddleware, requestLoggerMiddleware, securityHeadersMiddleware } from './core/http.js';
import { mountAuthRoutes } from './routes/auth.js';
import { createCrmRouter } from './routes/crm.js';
import { createSalesRouter } from './routes/sales.js';
import { createOutreachRouter } from './routes/outreach.js';
import { createMarketingRouter } from './routes/marketing.js';
import { createProjectsRouter } from './routes/projects.js';
import { createOperationsRouter } from './routes/operations.js';
import { createFinanceRouter } from './routes/finance.js';
import { createCommunicationsRouter } from './routes/communications.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createHrRouter } from './routes/hr.js';
import { createKnowledgeRouter } from './routes/knowledge.js';
import { createAiRouter } from './routes/ai.js';
import { createAutomationRouter } from './routes/automation.js';
import { createSystemRouter, publicHealthHandler } from './routes/system.js';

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
