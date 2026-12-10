/**
 * Envelope encryption for project secrets (ADR-2).
 *
 * AES-256-GCM with a fresh 12-byte nonce per value. The key-encryption key
 * (KEK) lives outside the database (`AG_KEK_V1`, base64 of 32 bytes), and
 * each row records which key version sealed it so keys can be rotated.
 * The row's identity (project, kind, name, key version) is bound as
 * additional authenticated data, so a ciphertext copied onto another
 * project's row fails to decrypt.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface SealedSecret {
  keyVersion: number;
  nonce: Buffer;
  /** Ciphertext followed by the 16-byte GCM tag. */
  ciphertext: Buffer;
}

export interface SecretContext {
  projectId: string;
  kind: string;
  name: string;
}

export class Envelope {
  private readonly keys: Map<number, Buffer>;
  private readonly current: number;

  constructor(keys: Map<number, Buffer>, current: number) {
    for (const [v, k] of keys) if (k.length !== 32) throw new Error(`KEK v${v} must be 32 bytes`);
    if (!keys.has(current)) throw new Error(`KEK v${current} is missing`);
    this.keys = keys;
    this.current = current;
  }

  private aad(ctx: SecretContext, version: number): Buffer {
    return Buffer.from(JSON.stringify(["agent-gate/project-secret/v1", ctx.projectId, ctx.kind, ctx.name, version]), "utf8");
  }

  seal(plaintext: string, ctx: SecretContext): SealedSecret {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.keys.get(this.current)!, nonce);
    cipher.setAAD(this.aad(ctx, this.current));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
    return { keyVersion: this.current, nonce, ciphertext };
  }

  open(sealed: SealedSecret, ctx: SecretContext): string {
    const key = this.keys.get(sealed.keyVersion);
    if (!key) throw new Error(`KEK v${sealed.keyVersion} is not configured`);
    const tag = sealed.ciphertext.subarray(sealed.ciphertext.length - 16);
    const body = sealed.ciphertext.subarray(0, sealed.ciphertext.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.nonce);
    decipher.setAAD(this.aad(ctx, sealed.keyVersion));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  }
}

/** Reads AG_KEK_V1, AG_KEK_V2, … from the environment; the highest version seals new values. */
export function envelopeFromEnv(env: NodeJS.ProcessEnv, allowDevKey: boolean): Envelope {
  const keys = new Map<number, Buffer>();
  for (const [name, value] of Object.entries(env)) {
    const m = /^AG_KEK_V(\d+)$/.exec(name);
    if (m && value) keys.set(Number(m[1]), Buffer.from(value, "base64"));
  }
  if (keys.size === 0) {
    if (!allowDevKey) throw new Error("AG_KEK_V1 is required.");
    console.warn("[agent-gate] AG_KEK_V1 is not set; using a fixed development key. Never do this in production.");
    keys.set(1, Buffer.alloc(32, 7));
  }
  return new Envelope(keys, Math.max(...keys.keys()));
}
