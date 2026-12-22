import { Hono } from 'hono';
import type { AppEnv } from '../core/http.js';
import { createModuleApp, forwardedFunction } from './module-app.js';
import { mountAuthRoutes } from '../routes/auth.js';
import { createCrmRouter } from '../routes/crm.js';
import { createSalesRouter } from '../routes/sales.js';
import { createOutreachRouter } from '../routes/outreach.js';
import { createMarketingRouter } from '../routes/marketing.js';
import { createProjectsRouter } from '../routes/projects.js';
import { createOperationsRouter } from '../routes/operations.js';
import { createFinanceRouter } from '../routes/finance.js';
import { createCommunicationsRouter } from '../routes/communications.js';
import { createDocumentsRouter } from '../routes/documents.js';
import { createHrRouter } from '../routes/hr.js';
import { createKnowledgeRouter } from '../routes/knowledge.js';
import { createAiRouter } from '../routes/ai.js';
import { createAutomationRouter } from '../routes/automation.js';
import { createSystemRouter } from '../routes/system.js';

export const FUNCTION_NAMES = [
  'auth', 'crm', 'sales', 'outreach', 'projects', 'finance', 'marketing', 'operations', 'communications', 'ai', 'automation', 'system',
] as const;

export type FunctionName = (typeof FUNCTION_NAMES)[number];

/** Single-module routers (system also serves documents, hr and knowledge via `__m`). */
const MODULE_ROUTERS: Record<Exclude<FunctionName, 'auth' | 'system'>, () => Hono<AppEnv>> = {
  crm: createCrmRouter,
  sales: createSalesRouter,
  outreach: createOutreachRouter,
  marketing: createMarketingRouter,
  projects: createProjectsRouter,
  operations: createOperationsRouter,
  finance: createFinanceRouter,
  communications: createCommunicationsRouter,
  ai: createAiRouter,
  automation: createAutomationRouter,
};

function authRouter(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  mountAuthRoutes(app);
  return app;
}

/** Build the Hono app for one Vercel function (exactly these 12 exist in api/). */
export function createFunctionApp(name: FunctionName): Hono<AppEnv> {
  if (name === 'system') {
    const inner = createModuleApp({
      system: createSystemRouter(),
      documents: createDocumentsRouter(),
      hr: createHrRouter(),
      knowledge: createKnowledgeRouter(),
    });
    return forwardedFunction({ inner, defaultModule: 'system', allowedModules: ['system', 'documents', 'hr', 'knowledge'] });
  }
  if (name === 'auth') {
    const inner = createModuleApp({ auth: authRouter() });
    return forwardedFunction({ inner, defaultModule: 'auth' });
  }
  const router = MODULE_ROUTERS[name]();
  const inner = createModuleApp({ [name]: router });
  return forwardedFunction({ inner, defaultModule: name });
}
