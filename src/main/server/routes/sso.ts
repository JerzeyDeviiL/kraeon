// SSO HTTP endpoints: Google OIDC start/callback (loopback or server URL),
// SAML ACS + SP metadata, require-SSO enforcement (handled in auth.ts login).
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DB } from '../../db/index.js';
import { ssoConfig, pkcePair, googleAuthUrl, googleExchangeCode, validateGoogleIdToken, ssoProvision, validateSamlResponse, createScimToken, samlLoginUrl } from '../../sso.js';
import { audit } from '../../audit.js';
import { getSetting } from '../../db/repo/settings.js';

// Pending OIDC transactions (state → verifier+nonce). In-memory is fine —
// a restart just restarts the login.
const pending = new Map<string, { verifier: string; nonce: string; created: number }>();

export function registerSsoRoutes(app: FastifyInstance, db: DB): void {
  const externalBase = (proto: string, host: string) => `${proto}://${host}`;

  // Discovery for the login page
  app.get('/api/auth/sso', async () => {
    const cfg = ssoConfig(db);
    return { google: cfg.googleEnabled && !!cfg.googleClientId, saml: cfg.samlEnabled && !!cfg.samlEntryPoint };
  });

  app.get('/api/auth/google/start', async (req, reply) => {
    const cfg = ssoConfig(db);
    if (!cfg.googleEnabled || !cfg.googleClientId)
      return reply.code(400).send({ error: 'Google sign-in is not configured' });
    const { verifier, challenge } = pkcePair();
    const state = randomBytes(16).toString('base64url');
    const nonce = randomUUID();
    pending.set(state, { verifier, nonce, created: Date.now() });
    const redirectUri = `${externalBase(req.protocol, req.headers.host ?? 'localhost')}/api/auth/google/callback`;
    return reply.redirect(googleAuthUrl(cfg, redirectUri, state, challenge, nonce));
  });

  app.get('/api/auth/google/callback', async (req, reply) => {
    const cfg = ssoConfig(db);
    const q = req.query as { code?: string; state?: string; error?: string };
    if (q.error) return reply.code(400).send({ error: q.error });
    const tx = q.state ? pending.get(q.state) : null;
    if (!tx || !q.code) return reply.code(400).send({ error: 'Invalid or expired sign-in state' });
    pending.delete(q.state!);
    const redirectUri = `${externalBase(req.protocol, req.headers.host ?? 'localhost')}/api/auth/google/callback`;
    const ex = await googleExchangeCode(cfg, q.code, redirectUri, tx.verifier);
    if ('error' in ex) return reply.code(400).send({ error: ex.error });
    const claims = await validateGoogleIdToken(cfg, ex.id_token, tx.nonce);
    if ('error' in claims) return reply.code(400).send({ error: claims.error });
    const prov = ssoProvision(db, claims.email, claims.name, 'google');
    if ('error' in prov) return reply.code(403).send({ error: prov.error });
    // bounce into the SPA with the session cookie set
    reply.header('Set-Cookie', `kraeon=${prov.session}; Path=/; HttpOnly; SameSite=Lax${req.protocol === 'https' ? '; Secure' : ''}`);
    return reply.redirect('/#/guides');
  });

  // SP-initiated login: bounce the browser to the IdP entry point.
  app.get('/api/auth/saml/start', async (req, reply) => {
    const cfg = ssoConfig(db);
    if (!cfg.samlEnabled || !cfg.samlEntryPoint)
      return reply.code(400).send({ error: 'SAML is not configured' });
    return reply.redirect(samlLoginUrl(db, ''));
  });

  app.post('/api/auth/saml/callback', async (req, reply) => {
    const cfg = ssoConfig(db);
    if (!cfg.samlEnabled) return reply.code(400).send({ error: 'SAML is not configured' });
    const body = req.body as { SAMLResponse?: string };
    if (!body.SAMLResponse) return reply.code(400).send({ error: 'SAMLResponse required' });
    const prof = await validateSamlResponse(db, body.SAMLResponse);
    if ('error' in prof) return reply.code(400).send({ error: prof.error });
    const prov = ssoProvision(db, prof.email, prof.name, 'saml');
    if ('error' in prov) return reply.code(403).send({ error: prov.error });
    // group → workspace mapping (settings sso.groupMap: {"IdP group":"wsId:role"})
    try {
      const map = JSON.parse(getSetting(db, 'sso.groupMap') ?? '{}') as Record<string, string>;
      for (const g of prof.groups) {
        const target = map[g];
        if (!target) continue;
        const [wsId, role] = target.split(':');
        const { addMember, memberRole } = await import('../../db/repo/workspaces.js');
        if (wsId && !memberRole(db, wsId, prov.user.id))
          addMember(db, wsId, prov.user.id, (role ?? 'editor') as never);
      }
    } catch { /* ignore bad map */ }
    reply.header('Set-Cookie', `kraeon=${prov.session}; Path=/; HttpOnly; SameSite=Lax${req.protocol === 'https' ? '; Secure' : ''}`);
    return reply.redirect('/#/guides');
  });

  app.get('/api/auth/saml/metadata', async (_req, reply) => {
    const cfg = ssoConfig(db);
    reply.type('application/xml').send(`<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${cfg.samlIssuer}">
  <md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="/api/auth/saml/callback" index="0" isDefault="true"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>`);
  });

  // SCIM token management (org admin)
  app.post('/api/security/scim-token', async (req, reply) => {
    if (!req.user || (req.user.org_role !== 'owner' && req.user.org_role !== 'admin'))
      return reply.code(403).send({ error: 'Org admins only' });
    const raw = createScimToken(db);
    audit(db, req.user.id, 'scim.token_created', 'settings', 'scim');
    return { token: raw }; // shown once
  });
}


