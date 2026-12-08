import type { FastifyInstance } from 'fastify';

// Solo edition is single-user with no sign-in: every route family that only
// makes sense with multiple users, invitations, SSO/SCIM provisioning or
// view analytics answers 404 — the same as an unknown route — so the SPA can
// hide those surfaces without special error handling.
//
// Matching is done on the route the server resolved (e.g.
// "/api/workspaces/:id/members"), never on the raw URL: the router decodes
// percent-encoding, so "/api/%61nalytics" reaches the analytics handler and a
// check on the raw text would wave it through. Query strings and trailing
// slashes are not part of the resolved route either.
// GET /api/setup stays reachable (it reports edition/needsSetup); only
// POST /api/setup is blocked.

const BLOCKED = [
  /^\/api\/analytics(\/|$)/,
  /^\/api\/public\/view(\/|$)/,
  /^\/api\/workspaces\/[^/]+\/members(\/|$)/,
  /^\/api\/workspaces\/[^/]+\/invites(\/|$)/,
  /^\/api\/invites(\/|$)/,
  /^\/api\/org\/users(\/|$)/,
  /^\/api\/org\/workspaces(\/|$)/,
  /^\/api\/org\/settings(\/|$)/,
  /^\/api\/org\/audit(\/|$)/,
  /^\/api\/guides\/[^/]+\/access(\/|$)/,
  /^\/api\/setup\/claim$/,
  /^\/api\/auth\/login$/,
  /^\/api\/auth\/sso(\/|$)/,
  /^\/api\/auth\/google(\/|$)/,
  /^\/api\/auth\/saml(\/|$)/,
  /^\/api\/security\/scim-token$/,
  /^\/scim\/v2(\/|$)/,
];

function routePath(route: string | undefined): string {
  const trimmed = (route ?? '').replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

export function registerSoloGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const path = routePath(req.routeOptions.url);
    if (path === '/api/setup') {
      if (req.method === 'POST') {
        return reply.code(404).send({ error: 'Not available in the single-user edition.' });
      }
      return;
    }
    if (BLOCKED.some((re) => re.test(path))) {
      return reply.code(404).send({ error: 'Not available in the single-user edition.' });
    }
  });
}
