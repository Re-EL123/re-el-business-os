import { handle } from '@hono/node-server/vercel';
import { createFunctionApp } from '../server/functions/apps.js';

// Vercel serverless entry point. Exactly 12 functions exist in api/ (see scripts/check-vercel-functions.js).
const app = createFunctionApp('communications');

export default handle(app);
