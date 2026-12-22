import { Hono } from 'hono';
import type { AppEnv } from '../core/http.js';
import { apiErrorHandler, corsMiddleware, notFoundHandler, requestIdMiddleware, requestLoggerMiddleware, securityHeadersMiddleware } from '../core/http.js';

/**
 * Vercel rewrites cannot preserve sub-paths when routing to a function root, so
 * vercel.json rewrites `/api/v1/<module>/:path*` to `/api/<fn>?__p=:path*`.
 * This wrapper rebuilds the internal path before handing the request to the
 * function's real Hono app. `__m` lets the system function serve documents,
 * hr and knowledge from the same deployment unit.
 */
export function forwardedFunction(opts: { inner: Hono<AppEnv>; defaultModule: string; allowedModules?: string[] }): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requestIdMiddleware());
  app.use('*', corsMiddleware);
  app.onError(apiErrorHandler);
  app.use('*', requestLoggerMiddleware);
  app.use('*', securityHeadersMiddleware);

  app.all('*', async (c) => {
    const req = c.req.raw;
    const url = new URL(req.url);
    const pathParam = url.searchParams.get('__p');
    const moduleParam = url.searchParams.get('__m') ?? opts.defaultModule;
    if (pathParam === null) return opts.inner.fetch(req);
    if (opts.allowedModules && !opts.allowedModules.includes(moduleParam)) {
      return c.json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: `Module "${moduleParam}" is not served by this function.`, details: [] } }, 404);
    }
    url.searchParams.delete('__p');
    url.searchParams.delete('__m');
    const suffix = pathParam.replace(/^\/+/, '');
    url.pathname = suffix ? `/api/v1/${moduleParam}/${suffix}` : `/api/v1/${moduleParam}`;
    const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers: req.headers };
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
      init.body = req.body;
      init.duplex = 'half';
    }
    return opts.inner.fetch(new Request(url.toString(), init));
  });
  return app;
}

/** Mount a set of module routers under several prefixes so direct function URLs also work. */
export function createModuleApp(modules: Record<string, Hono<AppEnv>>, prefixes: string[] = ['/api/v1', '/api']): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError(apiErrorHandler);
  app.notFound(notFoundHandler);
  for (const [key, router] of Object.entries(modules)) {
    for (const prefix of prefixes) {
      app.route(`${prefix}/${key}`, router);
    }
  }
  return app;
}
