import { oidcProviderNames, type OidcProviderName } from '@instiora/shared';
import {
  authorizationCodeGrant, buildAuthorizationUrl, calculatePKCECodeChallenge, ClientSecretPost,
  discovery, enableNonRepudiationChecks, type Configuration,
} from 'openid-client';

interface ProviderOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
}

interface AuthorizationFlow {
  state: string;
  nonce: string;
  verifier: string;
}

export interface OidcProvider {
  authorizationUrl(flow: AuthorizationFlow & { reauth: boolean }): Promise<URL>;
  exchange(query: URLSearchParams, flow: AuthorizationFlow): Promise<Record<string, unknown>>;
}

export type OidcProviders = Partial<Record<OidcProviderName, OidcProvider>>;

const issuers: Record<OidcProviderName, string> = {
  google: 'https://accounts.google.com',
  microsoft: 'https://login.microsoftonline.com/common/v2.0',
};

function createProvider(provider: OidcProviderName, options: ProviderOptions): OidcProvider {
  const { clientId, clientSecret, redirectUri } = options;
  let configuring: Promise<Configuration> | undefined;
  function configuration() {
    configuring ??= discovery(new URL(issuers[provider]), clientId, { id_token_signed_response_alg: 'RS256' },
      ClientSecretPost(clientSecret), { execute: [enableNonRepudiationChecks], timeout: 8 }).catch((error: unknown) => {
      configuring = undefined;
      throw error;
    });
    return configuring;
  }

  return {
    async authorizationUrl({ state, nonce, verifier, reauth }) {
      const config = await configuration();
      const params: Record<string, string> = {
        response_type: 'code',
        redirect_uri: redirectUri.href,
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: await calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      };
      if (reauth) {
        params.prompt = provider === 'microsoft' ? 'login' : 'select_account';
        params.claims = JSON.stringify({ id_token: { auth_time: { essential: true } } });
      }
      return buildAuthorizationUrl(config, params);
    },
    async exchange(query, { state, nonce, verifier }) {
      const callback = new URL(redirectUri);
      callback.search = query.toString();
      const tokens = await authorizationCodeGrant(await configuration(), callback, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
      });
      const claims = tokens.claims();
      if (!claims) throw new Error('Provider did not return an ID token');
      return claims;
    },
  };
}

export function createOidcProviders(config: Partial<Record<OidcProviderName, ProviderOptions>>): OidcProviders {
  const providers: OidcProviders = {};
  for (const provider of oidcProviderNames) {
    const options = config[provider];
    if (options) providers[provider] = createProvider(provider, options);
  }
  return providers;
}
