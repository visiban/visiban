/**
 * Test-only OpenID Connect provider for connect-account.spec.ts (#3146).
 *
 * Just enough of discovery, authorize, token, jwks and userinfo for allauth's
 * authorization-code flow. There is no login page and no client or secret
 * check: authorize redirects straight back with a code. It listens on loopback
 * only, is started by playwright.real.config.ts, and nothing in the app imports
 * it. Node standard library only.
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:http'

const port = Number(process.env.E2E_IDP_PORT) || 8112
const issuer = `http://localhost:${port}`
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }
const codes = new Map()
const tokens = new Map()

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

function idToken(claims, audience) {
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', kid: 'e2e', typ: 'JWT' })}.${b64({
    iss: issuer, aud: audience, iat: now, exp: now + 300, ...claims,
  })}`
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}

createServer((req, res) => {
  const url = new URL(req.url, issuer)
  if (url.pathname === '/.well-known/openid-configuration') {
    return json(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      jwks_uri: `${issuer}/jwks`,
      token_endpoint_auth_methods_supported: ['client_secret_post'],
    })
  }
  if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] })
  if (url.pathname === '/authorize') {
    const redirectUri = url.searchParams.get('redirect_uri') ?? ''
    const state = url.searchParams.get('state')
    if (!state || !/^http:\/\/(api\.[a-z0-9.-]+|localhost):/.test(redirectUri)) return json(res, 400, { error: 'invalid_request' })
    // A new identity each time, so no run finds it already connected.
    const sub = `stub-${randomBytes(6).toString('hex')}`
    const code = randomBytes(16).toString('hex')
    codes.set(code, { sub, clientId: url.searchParams.get('client_id') })
    const back = new URL(redirectUri)
    back.searchParams.set('code', code)
    back.searchParams.set('state', state)
    res.writeHead(302, { Location: back.href })
    return res.end()
  }
  if (url.pathname === '/token' && req.method === 'POST') {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const code = new URLSearchParams(body).get('code')
      const grant = codes.get(code)
      codes.delete(code)
      if (!grant) return json(res, 400, { error: 'invalid_grant' })
      const accessToken = randomBytes(16).toString('hex')
      const claims = { sub: grant.sub, email: `${grant.sub}@example.com`, email_verified: true }
      tokens.set(accessToken, claims)
      json(res, 200, {
        access_token: accessToken, token_type: 'Bearer', expires_in: 300,
        id_token: idToken(claims, grant.clientId),
      })
    })
    return
  }
  if (url.pathname === '/userinfo') {
    const claims = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    return claims ? json(res, 200, claims) : json(res, 401, { error: 'invalid_token' })
  }
  json(res, 404, { error: 'not_found' })
}).listen(port, '127.0.0.1')
