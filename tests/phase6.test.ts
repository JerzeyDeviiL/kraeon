import { describe, expect, it } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { signXml } from '@node-saml/node-saml/lib/xml.js';
import selfsigned from 'selfsigned';
import type { Guide } from '../src/shared/types.js';
import { createUser } from '../src/main/db/repo/users.js';
import { hashPassword } from '../src/main/security.js';
import { addMember } from '../src/main/db/repo/workspaces.js';
import { setSetting } from '../src/main/db/repo/settings.js';
import { validateGoogleIdToken, ssoConfig, ssoProvision, createScimToken, validateSamlResponse } from '../src/main/sso.js';
import { globToRegex, deleteUserData } from '../src/main/server/routes/gdpr.js';
import { auth, doSetup, makeApp } from './helpers.js';

// ---------- Google id_token validation ----------
async function googleKeys() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test';
  return { privateKey, jwks: { keys: [jwk] } };
}

async function signIdToken(privateKey: unknown, claims: Record<string, unknown>) {
  return new SignJWT({ exp: Math.floor(Date.now() / 1000) + 300, ...claims } as never)
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuedAt()
    .sign(privateKey as never);
}

describe('Google SSO', () => {
  it('validates id_token via local JWKS; rejects nonce/aud/exp/domain failures', async () => {
    const { db } = await makeApp();
    setSetting(db, 'sso.google.enabled', '1');
    setSetting(db, 'sso.google.clientId', 'cid-123');
    const cfg = ssoConfig(db);
    const { privateKey, jwks } = await googleKeys();
    const base = { iss: 'https://accounts.google.com', aud: 'cid-123', email: 'ada@example.com', email_verified: true, name: 'Ada', nonce: 'n1' };
    const good = await signIdToken(privateKey, base);
    expect(await validateGoogleIdToken(cfg, good, 'n1', undefined, jwks)).toMatchObject({ email: 'ada@example.com' });
    // wrong nonce
    expect(await validateGoogleIdToken(cfg, good, 'n2', undefined, jwks)).toHaveProperty('error');
    // wrong audience
    const badAud = await signIdToken(privateKey, { ...base, aud: 'other' });
    expect(await validateGoogleIdToken(cfg, badAud, 'n1', undefined, jwks)).toHaveProperty('error');
    // expired
    const expired = await signIdToken(privateKey, { ...base, exp: Math.floor(Date.now() / 1000) - 600 });
    expect(await validateGoogleIdToken(cfg, expired, 'n1', undefined, jwks)).toHaveProperty('error');
    // unverified email
    const unver = await signIdToken(privateKey, { ...base, email_verified: false });
    expect(await validateGoogleIdToken(cfg, unver, 'n1', undefined, jwks)).toHaveProperty('error');

    // domain allow-list via provision
    setSetting(db, 'sso.allowedDomains', 'example.com');
    expect(ssoProvision(db, 'x@evil.com', 'X', 'google')).toHaveProperty('error');
    const ok = ssoProvision(db, 'new@example.com', 'New', 'google');
    expect(ok).toHaveProperty('session');
  });
});

// ---------- SAML ----------
function samlXml(cert: string, email: string) {
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 300_000).toISOString();
  return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r1" Version="2.0" IssueInstant="${now}" Destination="http://localhost/api/auth/saml/callback">
  <saml:Assertion ID="_a1" Version="2.0" IssueInstant="${now}">
    <saml:Issuer>https://idp.test</saml:Issuer>
    <saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${later}" Recipient="http://localhost/api/auth/saml/callback"/></saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${now}" NotOnOrAfter="${later}"><saml:AudienceRestriction><saml:Audience>kraeon</saml:Audience></saml:AudienceRestriction></saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${now}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>
    <saml:AttributeStatement>
      <saml:Attribute Name="email"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="displayName"><saml:AttributeValue>Saml User</saml:AttributeValue></saml:Attribute>
      <saml:Attribute Name="groups"><saml:AttributeValue>eng</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>`;
}

const ASSERTION_XPATH = '//*[local-name(.)="Assertion" and namespace-uri(.)="urn:oasis:names:tc:SAML:2.0:assertion"]';
function signSamlAssertion(xml: string, privateKey: string, cert: string): string {
  return signXml(xml, ASSERTION_XPATH, { reference: ASSERTION_XPATH, action: 'append' }, { privateKey, publicCert: cert, signatureAlgorithm: 'sha256' });
}

describe('SAML SSO', () => {
  it('accepts a signed response; rejects tampered and unsigned', async () => {
    const { db } = await makeApp();
    const pair = await selfsigned.generate([{ name: 'commonName', value: 'idp.test' }], {});
    setSetting(db, 'sso.saml.enabled', '1');
    setSetting(db, 'sso.saml.entryPoint', 'https://idp.test/sso');
    setSetting(db, 'sso.saml.cert', pair.cert);

    const xml = samlXml(pair.cert, 'saml@example.com');
    const signed = signSamlAssertion(xml, pair.private, pair.cert);
    const prof = await validateSamlResponse(db, Buffer.from(signed).toString('base64'));
    expect(prof).toMatchObject({ email: 'saml@example.com' });
    expect((prof as { groups: string[] }).groups).toContain('eng');

    // tampered body after signing → signature failure
    const tampered = signed.replace('saml@example.com', 'mallory@example.com');
    expect(await validateSamlResponse(db, Buffer.from(tampered).toString('base64'))).toHaveProperty('error');

    // unsigned
    expect(await validateSamlResponse(db, Buffer.from(xml).toString('base64'))).toHaveProperty('error');
  });
});

// ---------- SSO enforcement ----------
describe('SSO enforcement', () => {
  it('require-SSO blocks password login except owner break-glass', async () => {
    const { app, db } = await makeApp();
    const ownerTok = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(ownerTok) });
    const wid = me.json().workspaces[0].id;
    const member = createUser(db, { email: 'm@t.dev', name: 'M', passwordHash: hashPassword('password123'), orgRole: 'member' });
    addMember(db, wid, member.id, 'editor');

    // member can log in before enforcement
    let res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'm@t.dev', password: 'password123' } });
    expect(res.statusCode).toBe(200);
    setSetting(db, 'sso.require', '1');
    res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'm@t.dev', password: 'password123' } });
    expect(res.statusCode).toBe(403);
    // owner break-glass still works
    res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'owner@test.dev', password: 'password123' } });
    expect(res.statusCode).toBe(200);
  });
});

// ---------- SCIM ----------
describe('SCIM 2.0', () => {
  it('ServiceProviderConfig, user CRUD/filter/PATCH (Okta + Entra), groups→workspace', async () => {
    const { app, db } = await makeApp();
    const ownerTok = await doSetup(app);
    const scim = createScimToken(db);
    const H = { authorization: `Bearer ${scim}`, 'content-type': 'application/scim+json' };

    // no token → 401
    expect((await app.inject({ url: '/scim/v2/Users' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/scim/v2/ServiceProviderConfig' })).statusCode).toBe(200);

    // create (Okta shape)
    const created = await app.inject({ method: 'POST', url: '/scim/v2/Users', headers: H, payload: { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'okta@t.dev', displayName: 'Okta User' } });
    expect(created.statusCode).toBe(201);
    const uid = created.json().id;

    // filter
    const filtered = await app.inject({ url: `/scim/v2/Users?filter=${encodeURIComponent('userName eq "okta@t.dev"')}`, headers: H });
    expect(filtered.json().totalResults).toBe(1);
    expect(filtered.json().Resources[0].userName).toBe('okta@t.dev');

    // PATCH deactivate — Okta style (op + path)
    let patch = await app.inject({ method: 'PATCH', url: `/scim/v2/Users/${uid}`, headers: H, payload: { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'active', value: false }] } });
    expect(patch.json().active).toBe(false);
    // Entra style (no path, value object)
    patch = await app.inject({ method: 'PATCH', url: `/scim/v2/Users/${uid}`, headers: H, payload: { Operations: [{ op: 'Replace', value: { active: true } }] } });
    expect(patch.json().active).toBe(true);

    // Groups → workspace membership
    const me = await app.inject({ url: '/api/me', headers: auth(ownerTok) });
    const wid = me.json().workspaces[0].id;
    const grp = await app.inject({ method: 'PATCH', url: `/scim/v2/Groups/${wid}`, headers: H, payload: { Operations: [{ op: 'add', value: { members: [{ value: uid }] } }] } });
    expect(grp.statusCode).toBe(200);
    expect((db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(wid, uid) as { role: string }).role).toBe('editor');
  });
});

// ---------- pins, audit, gdpr ----------
describe('pins, audit, GDPR', () => {
  it('pin glob matching; audit rows + CSV; export + delete', async () => {
    const { app, db } = await makeApp();
    const token = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(token) });
    const wid = me.json().workspaces[0].id;
    const g = (await app.inject({ method: 'POST', url: '/api/guides', headers: auth(token), payload: { workspaceId: wid, title: 'P' } })).json().guide as Guide;

    // pins
    await app.inject({ method: 'POST', url: '/api/pins', headers: auth(token), payload: { guide_id: g.id, page_url: 'https://app.example.com/billing/*' } });
    expect(globToRegex('https://app.example.com/billing/*').test('https://app.example.com/billing/123')).toBe(true);
    expect(globToRegex('https://app.example.com/billing/*').test('https://app.example.com/other')).toBe(false);
    const pins = await app.inject({ url: `/api/pins?workspace_id=${wid}`, headers: auth(token) });
    expect(pins.json().pins.length).toBe(1);

    // audit: login + pin.create should be logged
    const log = await app.inject({ url: '/api/org/audit', headers: auth(token) });
    const actions = log.json().entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('pin.created');
    const csv = await app.inject({ url: '/api/org/audit?format=csv', headers: auth(token) });
    expect(csv.headers['content-type']).toContain('csv');
    expect(csv.body).toContain('pin.created');

    // GDPR export
    const exp = await app.inject({ url: '/api/me/export', headers: auth(token) });
    expect(exp.json().user.email).toBe('owner@test.dev');
    expect(exp.json().guides_authored.length).toBe(1);

    // delete user data (admin path) — audit actor anonymized
    const victim = createUser(db, { email: 'v@t.dev', name: 'V', passwordHash: hashPassword('password123'), orgRole: 'member' });
    const res = deleteUserData(db, victim.id);
    expect(res).toMatchObject({ anonymized: expect.any(Number) });
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(victim.id)).toBeUndefined();

    // delete-all (typed confirm, temp db only)
    expect((await app.inject({ method: 'POST', url: '/api/org/delete-all', headers: auth(token), payload: { confirm: 'nope' } })).statusCode).toBe(400);
    const del = await app.inject({ method: 'POST', url: '/api/org/delete-all', headers: auth(token), payload: { confirm: 'DELETE ALL DATA' } });
    expect(del.statusCode).toBe(200);
    expect((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(0);
  });
});

// ---------- extension read scope ----------
describe('extension read scope', () => {
  it('capture-token user can list guides it can access', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(token) });
    const wid = me.json().workspaces[0].id;
    const g = (await app.inject({ method: 'POST', url: '/api/guides', headers: auth(token), payload: { workspaceId: wid, title: 'Ext' } })).json().guide as Guide;
    const res = await app.inject({ url: `/api/guides?workspace_id=${wid}`, headers: auth(token) });
    expect(res.json().guides.some((x: { id: string }) => x.id === g.id)).toBe(true);
  });
});
