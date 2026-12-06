/**
 * PKCE (RFC 7636) for PolyX Unified Login: a random verifier stays in this tab; only its SHA-256
 * challenge goes to PolyX. The verifier is sent once, to /api/polyx/callback, which swaps it with
 * the code for tokens.
 */

const base64Url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const randomString = (byteLength = 32) => base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));

export type Pkce = { verifier: string; challenge: string; state: string };

export async function challengeFor(verifier: string): Promise<string> {
  return base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

/** A fresh verifier (43 characters), its S256 challenge and a `state` value. */
export async function createPkce(): Promise<Pkce> {
  const verifier = randomString(32);
  return { verifier, challenge: await challengeFor(verifier), state: randomString(16) };
}
