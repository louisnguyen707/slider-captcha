import { createHmac, timingSafeEqual } from "node:crypto";
import type { TokenPayload } from "./types.ts";

/** token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, payload part)) */
export function signToken(payload: TokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/** Returns the payload if the signature is valid. Expiry, scope and single-use are checked by the caller. */
export function readToken(token: string, secret: string): TokenPayload | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
  } catch {
    return null;
  }
}
