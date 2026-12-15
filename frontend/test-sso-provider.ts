/**
 * A fake Entra tenant for `team sso` browser-test stacks: discovery, keys, a
 * page to pick who signs in, tokens, and photos, as Microsoft Graph has them.
 * Its issuer is on `localhost`, as oodi's config asks, and its page on
 * `127.0.0.1`, another site than the app's, so its answers are cross-site
 * navigations, as a real provider's.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';

export type ProviderUser = {
  id: string;
  name: string;
  email: string;
  roles: string[];
  /** Refused at the provider, as one who isn't assigned to the app, also when refreshing. */
  disabled?: boolean;
  /** Their photo at Microsoft Graph, base64; without one, it answers 404. */
  photo?: string;
};

export type ProviderChange = {
  /** Replaces the users named, or adds them. */
  users?: ProviderUser[];
  /** An error the token endpoint answers with; `null` ends it. */
  tokenError?: string | null;
  /** Answers everything with 503. */
  down?: boolean;
};

const TENANT = '8c4c21f6-9d61-4b2f-a1ab-0c4a1f6d3a55';
const CLIENT = 'oodi-test';

export function startProvider(redirectUri: string) {
  const secret = randomBytes(18).toString('base64url');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const users = new Map<string, ProviderUser>();
  const codes = new Map<string, { user: ProviderUser; nonce: string; challenge: string }>();
  const refreshTokens = new Map<string, string>();
  const accessTokens = new Map<string, string>();
  let tokenError: string | null = null;
  let down = false;

  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const idToken = (user: ProviderUser, nonce?: string) => {
    const now = Math.floor(Date.now() / 1000);
    const text = `${part({ alg: 'RS256', typ: 'JWT', kid: 'test' })}.${part({
      iss: issuer,
      aud: CLIENT,
      sub: `pairwise-${user.id}`,
      oid: user.id,
      tid: TENANT,
      nonce,
      iat: now,
      exp: now + 3600,
      name: user.name,
      preferred_username: user.email,
      ...(user.roles.length ? { roles: user.roles } : {}),
    })}`;
    return `${text}.${sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url')}`;
  };

  // The page: a link per user, each with the answer it gives.
  const authorize = (query: URLSearchParams) => {
    if (query.get('client_id') !== CLIENT || query.get('redirect_uri') !== redirectUri) {
      return new Response('Unknown app', { status: 400 });
    }
    const links = [...users.values()].map((user) => {
      const pick = new URLSearchParams(query);
      pick.set('user', user.id);
      return `<p><a href="/pick?${pick.toString().replaceAll('&', '&amp;')}">${user.name}</a></p>`;
    });
    return new Response(`<!doctype html><title>Fake provider</title><h1>Pick an account</h1>${links.join('')}`, {
      headers: { 'Content-Type': 'text/html' },
    });
  };
  const pick = (query: URLSearchParams) => {
    const user = users.get(query.get('user') ?? '');
    const answer = new URL(redirectUri);
    answer.searchParams.set('state', query.get('state') ?? '');
    if (!user || user.disabled) {
      answer.searchParams.set('error', 'access_denied');
      answer.searchParams.set('error_description', 'AADSTS50105: not assigned');
    } else {
      const code = randomBytes(18).toString('base64url');
      const challenge = query.get('code_challenge') ?? '';
      codes.set(code, { user, nonce: query.get('nonce') ?? '', challenge });
      answer.searchParams.set('code', code);
    }
    return Response.redirect(answer.href, 302);
  };
  const token = (form: URLSearchParams) => {
    const refuse = (error: string) => Response.json({ error }, { status: 400 });
    if (tokenError) return refuse(tokenError);
    if (form.get('client_id') !== CLIENT || form.get('client_secret') !== secret) return refuse('invalid_client');
    const grant = (user: ProviderUser, nonce?: string) => {
      const accessToken = randomBytes(18).toString('base64url');
      const refreshToken = randomBytes(18).toString('base64url');
      accessTokens.set(accessToken, user.id);
      refreshTokens.set(refreshToken, user.id);
      return Response.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: refreshToken,
        id_token: idToken(user, nonce),
      });
    };
    if (form.get('grant_type') === 'refresh_token') {
      const user = users.get(refreshTokens.get(form.get('refresh_token') ?? '') ?? '');
      return user && !user.disabled ? grant(user) : refuse('invalid_grant');
    }
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (!code || code.challenge !== challenge || form.get('redirect_uri') !== redirectUri) {
      return refuse('invalid_grant');
    }
    return grant(code.user, code.nonce);
  };

  const photo = (authorization: string | null) => {
    const id = accessTokens.get(authorization?.replace('Bearer ', '') ?? '');
    if (!id) return new Response(null, { status: 401 });
    const data = users.get(id)?.photo;
    return data ? new Response(Buffer.from(data, 'base64')) : new Response(null, { status: 404 });
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/test') {
        const change = (await request.json()) as ProviderChange;
        for (const user of change.users ?? []) users.set(user.id, user);
        if (change.tokenError !== undefined) tokenError = change.tokenError;
        if (change.down !== undefined) down = change.down;
        return new Response(null, { status: 204 });
      }
      if (down) return new Response('Down', { status: 503 });
      switch (url.pathname) {
        case `/${TENANT}/v2.0/.well-known/openid-configuration`:
          return Response.json({
            issuer,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            jwks_uri: `${origin}/keys`,
            response_types_supported: ['code'],
            subject_types_supported: ['pairwise'],
            id_token_signing_alg_values_supported: ['RS256'],
          });
        case '/keys':
          return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig' }] });
        case '/authorize':
          return authorize(url.searchParams);
        case '/pick':
          return pick(url.searchParams);
        case '/token':
          return token(new URLSearchParams(await request.text()));
        case '/v1.0/me/photo/$value':
          return photo(request.headers.get('authorization'));
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  // A stack that fails to start mustn't keep the harness running.
  server.unref();
  const origin = `http://127.0.0.1:${server.port}`;
  const issuer = `http://localhost:${server.port}/${TENANT}/v2.0`;

  return {
    url: origin,
    /** `[sso]` for this provider, its secret written to `secretFile`. */
    config(secretFile: string) {
      writeFileSync(secretFile, `${secret}\n`, { mode: 0o600 });
      return [
        '[sso]',
        `issuer = "${issuer}"`,
        `client-id = "${CLIENT}"`,
        `client-secret-file = "${secretFile}"`,
        'admin-role = "oodi.admin"',
        'member-role = "oodi.member"',
        '',
      ].join('\n');
    },
    stop: () => void server.stop(true),
  };
}
