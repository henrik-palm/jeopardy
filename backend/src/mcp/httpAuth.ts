import { createHash, timingSafeEqual } from 'node:crypto';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { RequestHandler } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export const MCP_PATH = '/mcp';
export const MCP_METADATA_PATH = '/.well-known/oauth-protected-resource/mcp';

export function secureUrl(value: string, setting: string): URL {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash) {
    throw new Error(`${setting} must be an HTTPS URL or a loopback HTTP URL.`);
  }
  return url;
}

export function httpMcpAuth(resource: URL, env: NodeJS.ProcessEnv) {
  const proxyToken = env.PROXY_AUTH_TOKEN;
  if (!proxyToken) {
    const passcode = env.HOST_PASSCODE;
    if (!passcode) throw new Error('Set HOST_PASSCODE to enable HTTP MCP in standalone mode.');
    const expected = createHash('sha256').update(passcode).digest();
    const authenticate: RequestHandler = (req, res, next) => {
      const token = /^Bearer ([^\s,]+)$/i.exec(req.get('Authorization') ?? '')?.[1];
      if (!token || !timingSafeEqual(expected, createHash('sha256').update(token).digest())) {
        res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'Host authentication required' });
        return;
      }
      next();
    };
    return { authenticate, headers: () => ({ 'X-Host-Passcode': passcode }), issuer: undefined };
  }

  const issuer = env.SSO_ISSUER;
  const jwksUrl = env.JEOPARDY_MCP_JWKS_URL;
  if (!issuer || !jwksUrl) throw new Error('Set SSO_ISSUER and JEOPARDY_MCP_JWKS_URL to enable HTTP MCP in SSO mode.');
  secureUrl(issuer, 'SSO_ISSUER');
  const scope = env.JEOPARDY_MCP_SCOPE || 'jeopardy:mcp';
  if (!/^[\w:./-]+$/.test(scope)) throw new Error('JEOPARDY_MCP_SCOPE must be one OAuth scope.');
  const jwks = createRemoteJWKSet(secureUrl(jwksUrl, 'JEOPARDY_MCP_JWKS_URL'));
  const resourceMetadataUrl = new URL(MCP_METADATA_PATH, resource.origin).href;
  const authenticate = requireBearerAuth({
    expectedResource: resource,
    resourceMetadataUrl,
    requiredScopes: [scope],
    verifier: {
      async verifyAccessToken(token) {
        try {
          const { payload } = await jwtVerify(token, jwks, {
            issuer, audience: resource.href, requiredClaims: ['sub', 'exp'],
          });
          if (!payload.sub || !/^[\x21-\x7e]{1,255}$/.test(payload.sub)) throw new Error('Invalid subject');
          const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
          return { token, clientId: payload.sub, scopes, expiresAt: payload.exp, resource };
        } catch {
          throw new InvalidTokenError('Invalid Jeopardy MCP access token');
        }
      },
    },
  });
  return {
    authenticate, issuer, scope,
    headers: (subject: string) => ({ 'X-Jeopardy-Admin': proxyToken, 'X-Auth-Request-User': subject }),
  };
}
