// Test only: a fresh RS256 key pair and Cloudflare Access style tokens for the table browser suite
// (test_board_table.py). Usage: node access-keys.mjs <team-domain> <aud> <seconds-valid> <email>...
// Prints JSON { jwks: '{"keys":[...]}', tokens: { <email>: <jwt> } }. The private key never leaves this process.
import { generateKeyPairSync, createSign, randomUUID } from 'node:crypto';

const [team, aud, seconds, ...emails] = process.argv.slice(2);
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = `e2e-${randomUUID()}`;
const jwk = publicKey.export({ format: 'jwk' });
const jwks = JSON.stringify({ keys: [{ kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] });
const now = Math.floor(Date.now() / 1000);
const tokens = {};
for (const email of emails) {
  const head = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({
      aud: [aud],
      email,
      exp: now + Number(seconds || 14400),
      iat: now,
      nbf: now,
      iss: `https://${team}`,
      type: 'app',
      sub: randomUUID(),
    }),
  );
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey);
  tokens[email] = `${head}.${body}.${b64url(sig)}`;
}
process.stdout.write(JSON.stringify({ jwks, tokens }));
