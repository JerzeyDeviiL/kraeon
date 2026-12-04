// SSO: Google OIDC (auth code + PKCE, id_token verified via JWKS with jose)
// and SAML 2.0 SP-initiated via @node-saml/node-saml. All config lives in
// settings; both support JIT provisioning + allowed-domain lists.
import { createRemoteJWKSet, jwtVerify, createLocalJWKSet, type JSONWebKeySet } from 'jose';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import type { DB } from './db/index.js';
import { getSetting, setSetting } from './db/repo/settings.js';
import { findUserByEmail, createUser } from './db/repo/users.js';
import { createSession } from './db/repo/sessions.js';
import { addMember, listWorkspaces } from './db/repo/workspaces.js';
import { isWorkspaceRole } from './server/perm.js';
import { audit } from './audit.js';
import type { User } from '../shared/types.js';

// ---------- helpers ----------
export function ssoConfig(db: DB) {
  return {
    googleEnabled: getSetting(db, 'sso.google.enabled') === '1',
    googleClientId: getSetting(db, 'sso.google.clientId') ?? '',
    googleClientSecret: getSetting(db, 'sso.google.clientSecret') ?? '',
    samlEnabled: getSetting(db, 'sso.saml.enabled') === '1',
    samlEntryPoint: getSetting(db, 'sso.saml.entryPoint') ?? '',
    samlCert: getSetting(db, 'sso.saml.cert') ?? '',
    samlIssuer: getSetting(db, 'sso.saml.issuer') ?? 'kraeon',
    allowedDomains: (getSetting(db, 'sso.allowedDomains') ?? '')
      .split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
    jitProvision: getSetting(db, 'sso.jit') !== '0',
    jitRole: isWorkspaceRole(getSetting(db, 'sso.jitRole')) ? (getSetting(db, 'sso.jitRole') as 'admin' | 'editor' | 'viewer') : 'editor',
    jitWorkspace: getSetting(db, 'sso.jitWorkspace') ?? '',
    requireSso: getSetting(db, 'sso.require') === '1',
  };
}

export function domainAllowed(cfg: ReturnType<typeof ssoConfig>, email: string): boolean {
  if (!cfg.allowedDomains.length) return true;
  const dom = email.split('@')[1]?.toLowerCase() ?? '';
  return cfg.allowedDomains.includes(dom);
}

/** Find or JIT-provision a user by verified SSO email. */
export function ssoProvision(
  db: DB,
  email: string,
  name: string,
  provider: 'google' | 'saml',
): { user: User; session: string } | { error: string } {
  const cfg = ssoConfig(db);
  if (!domainAllowed(cfg, email)) return { error: `Domain of ${email} is not allowed` };
  let user: User | null = findUserByEmail(db, email);
  if (!user) {
    if (!cfg.jitProvision) return { error: 'No account for this email and auto-provisioning is off' };
    user = createUser(db, {
      email,
      name: name || email.split('@')[0],
      passwordHash: randomBytes(32).toString('hex'), // SSO-only account: unusable password
      orgRole: 'member',
    });
    const ws = cfg.jitWorkspace || listWorkspaces(db, user.id)[0]?.id ||
      (db.prepare('SELECT id FROM workspaces WHERE archived_at IS NULL ORDER BY created_at LIMIT 1').get() as { id: string } | undefined)?.id;
    if (ws) addMember(db, ws, user.id, cfg.jitRole);
    audit(db, user.id, 'user.jit_provisioned', 'user', user.id, { provider });
  }
  const row = db.prepare('SELECT deactivated_at FROM users WHERE id = ?').get(user.id) as { deactivated_at: string | null };
  if (row.deactivated_at) return { error: 'Account is deactivated' };
  audit(db, user.id, `auth.sso_login.${provider}`, 'user', user.id);
  return { user, session: createSession(db, user.id) };
}

// ---------- Google OIDC ----------
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function googleAuthUrl(cfg: ReturnType<typeof ssoConfig>, redirectUri: string, state: string, challenge: string, nonce: string): string {
  const p = new URLSearchParams({
    client_id: cfg.googleClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${GOOGLE_AUTH}?${p}`;
}

export async function googleExchangeCode(
  cfg: ReturnType<typeof ssoConfig>,
  code: string,
  redirectUri: string,
  verifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id_token: string } | { error: string }> {
  const res = await fetchImpl(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.googleClientId,
      client_secret: cfg.googleClientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  const j = (await res.json()) as { id_token?: string; error?: string; error_description?: string };
  if (!res.ok || !j.id_token) return { error: j.error_description ?? j.error ?? `HTTP ${res.status}` };
  return { id_token: j.id_token };
}

export interface GoogleClaims {
  email: string;
  email_verified: boolean;
  name: string;
}

/** Validate a Google id_token. jwksUri is injectable for tests (local JWKS). */
export async function validateGoogleIdToken(
  cfg: ReturnType<typeof ssoConfig>,
  idToken: string,
  expectedNonce: string,
  jwksUri = GOOGLE_JWKS,
  keySet?: JSONWebKeySet,
): Promise<GoogleClaims | { error: string }> {
  try {
    const jwks = keySet ? createLocalJWKSet(keySet) : createRemoteJWKSet(new URL(jwksUri));
    const { payload } = await jwtVerify(idToken, jwks, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: cfg.googleClientId,
    });
    if (payload.nonce !== expectedNonce) return { error: 'Nonce mismatch' };
    if (!payload.email || payload.email_verified !== true) return { error: 'Email not verified' };
    return { email: String(payload.email), email_verified: true, name: String(payload.name ?? payload.email) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'token validation failed' };
  }
}

// ---------- SAML ----------
// Assertion replay cache: a captured SAMLResponse must not be usable twice.
// Keyed by the assertion/response ID, kept until NotOnOrAfter (fallback 10 min).
const samlReplay = new Map<string, number>();

function assertionIdAndExpiry(samlResponseB64: string): { id: string; expires: number } | null {
  try {
    const xml = Buffer.from(samlResponseB64, 'base64').toString('utf8');
    const id =
      /<(?:\w+:)?Assertion[^>]*\sID="([^"]+)"/.exec(xml)?.[1] ??
      /<(?:\w+:)?Response[^>]*\sID="([^"]+)"/.exec(xml)?.[1];
    if (!id) return null;
    const noa = /NotOnOrAfter="([^"]+)"/.exec(xml)?.[1];
    return { id, expires: noa ? Date.parse(noa) : Date.now() + 600_000 };
  } catch {
    return null;
  }
}

export async function validateSamlResponse(
  db: DB,
  samlResponseB64: string,
  callbackUrl = 'http://localhost/api/auth/saml/callback',
): Promise<{ email: string; name: string; groups: string[] } | { error: string }> {
  const cfg = ssoConfig(db);
  if (!cfg.samlEnabled || !cfg.samlEntryPoint || !cfg.samlCert)
    return { error: 'SAML is not configured' };
  try {
    const { SAML } = await import('@node-saml/node-saml');
    const saml = new SAML({
      issuer: cfg.samlIssuer,
      audience: cfg.samlIssuer,
      callbackUrl, // the ACS URL this response was posted to
      idpCert: cfg.samlCert,
      entryPoint: cfg.samlEntryPoint,
      wantAuthnResponseSigned: false, // IdPs commonly sign only the assertion; the assertion signature is required below
      wantAssertionsSigned: true,
    });
    const { profile } = await saml.validatePostResponseAsync({ SAMLResponse: samlResponseB64 });
    if (!profile) return { error: 'No profile in response' };
    const key = assertionIdAndExpiry(samlResponseB64);
    if (key) {
      const now = Date.now();
      for (const [k, exp] of samlReplay) if (exp <= now) samlReplay.delete(k);
      if (samlReplay.has(key.id)) return { error: 'This sign-in response was already used' };
      samlReplay.set(key.id, key.expires);
    }
    const p = profile as Record<string, unknown>;
    const email = String(p.email ?? p.mail ?? p.nameID ?? '');
    if (!email) return { error: 'No email attribute in assertion' };
    const groups = ([] as string[]).concat((p.groups ?? p.Group ?? []) as string[]).map(String);
    return {
      email,
      name: String(p.displayName ?? p.name ?? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() ?? email),
      groups,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'SAML validation failed' };
  }
}

export function samlLoginUrl(db: DB, relayState: string): string {
  const cfg = ssoConfig(db);
  return `${cfg.samlEntryPoint}?SAMLRequest=&RelayState=${encodeURIComponent(relayState)}`;
}

// SCIM bearer token helpers (hash at rest, show once)
export function createScimToken(db: DB): string {
  const raw = 'scim_' + randomBytes(24).toString('base64url');
  setSetting(db, 'scim.tokenHash', createHash('sha256').update(raw).digest('hex'));
  audit(db, null, 'scim.token_created', 'settings', 'scim');
  return raw;
}

export function checkScimToken(db: DB, raw: string): boolean {
  const hash = getSetting(db, 'scim.tokenHash');
  if (!hash || !raw) return false;
  const a = createHash('sha256').update(raw).digest();
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
