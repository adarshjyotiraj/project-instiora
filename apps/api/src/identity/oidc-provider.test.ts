import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOidcProviders } from './oidc-provider.js';

const googleIssuer = 'https://accounts.google.com';
const microsoftIssuer = 'https://login.microsoftonline.com/common/v2.0';
const microsoftTenant = '1fed16a4-e564-46e7-9cdd-44efcfcdaf9c';
const redirectUri = new URL('https://campus.example/api/v1/identity/oidc/google/callback');
const settings = { clientId: 'client-id', clientSecret: 'client-secret', redirectUri };
const flow = { state: 'opaque-state', nonce: 'unique-nonce', verifier: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' };

describe('OpenID Connect provider adapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function stubProvider(issuer: string, template = issuer) {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const { privateKey: differentKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    let token = '';
    const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
    const tokenUrl = `${issuer}/token`;
    const jwksUrl = `${issuer}/keys`;
    const requests = vi.fn(async (url: URL | string, init?: RequestInit) => {
      switch (url.toString()) {
        case discoveryUrl:
          return Response.json({
            issuer: template, authorization_endpoint: `${issuer}/authorize`, token_endpoint: tokenUrl,
            jwks_uri: jwksUrl, id_token_signing_alg_values_supported: ['RS256'],
          });
        case tokenUrl: {
          const fields = init?.body as URLSearchParams;
          expect(fields.get('code')).toBe('authorization-code');
          expect(fields.get('code_verifier')).toBe(flow.verifier);
          expect(fields.get('redirect_uri')).toBe(redirectUri.href);
          return Response.json({ access_token: 'unused', token_type: 'Bearer', id_token: token });
        }
        case jwksUrl:
          return Response.json({ keys: [{ ...jwk, kid: 'test-key', use: 'sig', alg: 'RS256' }] });
        default:
          throw new Error(`Unexpected provider URL ${url}`);
      }
    });
    vi.stubGlobal('fetch', requests);
    return {
      requests,
      async sign(extra: Record<string, unknown> = {}, invalidSignature = false) {
        token = await new SignJWT({ nonce: flow.nonce, ...extra })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
          .setIssuer(template.replace('{tenantid}', microsoftTenant)).setAudience(settings.clientId)
          .setSubject('provider-subject').setIssuedAt().setExpirationTime('5m')
          .sign(invalidSignature ? differentKey : privateKey);
      },
    };
  }

  it('sends S256 PKCE and only accepts a signed token matching the authorization state and nonce', async () => {
    const stub = await stubProvider(googleIssuer);
    const provider = createOidcProviders({ google: settings }).google!;
    expect(stub.requests).not.toHaveBeenCalled();
    const authorization = await provider.authorizationUrl({ ...flow, reauth: false });
    expect(authorization.origin).toBe(googleIssuer);
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      state: flow.state, nonce: flow.nonce, redirect_uri: redirectUri.href,
      response_type: 'code', code_challenge_method: 'S256',
    });
    expect(authorization.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const reauthentication = await provider.authorizationUrl({ ...flow, reauth: true });
    expect(reauthentication.searchParams.get('prompt')).toBe('select_account');
    expect(JSON.parse(reauthentication.searchParams.get('claims')!))
      .toEqual({ id_token: { auth_time: { essential: true } } });
    const response = new URLSearchParams({ state: flow.state, code: 'authorization-code' });
    const authTime = Math.floor(Date.now() / 1000);
    await stub.sign({ auth_time: authTime });
    await expect(provider.exchange(response, flow)).resolves.toMatchObject({ sub: 'provider-subject', auth_time: authTime });
    await expect(provider.exchange(response, { ...flow, state: 'wrong-state' })).rejects.toThrow();
    await stub.sign({ nonce: 'different-nonce' });
    await expect(provider.exchange(response, flow)).rejects.toThrow();
    await stub.sign({}, true);
    await expect(provider.exchange(response, flow)).rejects.toThrow();
  });

  it('validates signed Microsoft tenant issuer templates and requests a fresh sign-in', async () => {
    const stub = await stubProvider(microsoftIssuer, 'https://login.microsoftonline.com/{tenantid}/v2.0');
    const provider = createOidcProviders({ microsoft: settings }).microsoft!;
    const authorization = await provider.authorizationUrl({ ...flow, reauth: true });
    expect(authorization.searchParams.get('prompt')).toBe('login');
    expect(JSON.parse(authorization.searchParams.get('claims')!)).toEqual({ id_token: { auth_time: { essential: true } } });
    const response = new URLSearchParams({ state: flow.state, code: 'authorization-code' });
    const authTime = Math.floor(Date.now() / 1000);
    await stub.sign({ tid: microsoftTenant, auth_time: authTime });
    await expect(provider.exchange(response, flow)).resolves.toMatchObject({ tid: microsoftTenant, auth_time: authTime });
    await stub.sign({ tid: '1fed16a4-e564-46e7-9cdd-44efcfcdaf9d' });
    await expect(provider.exchange(response, flow)).rejects.toThrow();
  });
});
