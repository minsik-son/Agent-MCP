import { createHash } from "node:crypto";

/** Storage key for a token, code, session or uid: the raw value never reaches the database (T-09). */
export const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("base64url");

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM with a key derived from a server secret. Used for values that must be recoverable. */
export function createSealer(secret: string) {
  const key = createHash("sha256").update(`agent-gate:seal:${secret}`, "utf8").digest();
  return {
    seal(plain: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
    },
    open(sealed: string): string {
      const buf = Buffer.from(sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}
