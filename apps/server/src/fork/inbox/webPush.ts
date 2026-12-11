/**
 * Fork-only: Web Push with node:crypto alone — message encryption (RFC 8291, aes128gcm per
 * RFC 8188) and VAPID (RFC 8292) — so the fork adds no package and no lockfile churn.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- ECDH, HKDF and AES-GCM have no Effect equivalent.
import * as NodeCrypto from "node:crypto";

const {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} = NodeCrypto;

const b64url = (buffer: Uint8Array): string => Buffer.from(buffer).toString("base64url");
const fromB64url = (text: string): Buffer => Buffer.from(text, "base64url");

const hmac = (key: Uint8Array, data: Uint8Array): Buffer =>
  createHmac("sha256", key).update(data).digest();

/** HKDF-Expand for one block (length ≤ 32), which is all Web Push needs. */
const hkdfExpand = (prk: Uint8Array, info: Uint8Array, length: number): Buffer =>
  hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

export interface VapidKeys {
  /** Private key as JWK (P-256). */
  readonly privateJwk: Record<string, unknown>;
  /** Uncompressed public point, base64url: the `applicationServerKey` a browser subscribes with. */
  readonly publicKey: string;
}

export const createVapidJwk = (): Record<string, unknown> => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return privateKey.export({ format: "jwk" }) as Record<string, unknown>;
};

export const vapidKeysFrom = (privateJwk: Record<string, unknown>): VapidKeys => {
  const x = fromB64url(String(privateJwk.x));
  const y = fromB64url(String(privateJwk.y));
  return { privateJwk, publicKey: b64url(Buffer.concat([Buffer.from([4]), x, y])) };
};

/** The `Authorization` header for one push service origin. */
export const vapidAuthorization = (input: {
  readonly keys: VapidKeys;
  readonly endpoint: string;
  readonly subject: string;
  readonly nowSeconds: number;
}): string => {
  const audience = new URL(input.endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(
    Buffer.from(
      JSON.stringify({ aud: audience, exp: input.nowSeconds + 12 * 60 * 60, sub: input.subject }),
    ),
  );
  const unsigned = `${header}.${claims}`;
  const key = createPrivateKey({ key: input.keys.privateJwk as never, format: "jwk" });
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64url(signature)}, k=${input.keys.publicKey}`;
};

/**
 * Encrypts `payload` for one subscription (RFC 8291). `serverKey` and `salt` are for tests;
 * each real message gets a fresh key pair and salt.
 */
export const encryptPayload = (input: {
  readonly payload: Uint8Array;
  readonly p256dh: string;
  readonly auth: string;
  readonly serverKey?: { readonly privateKey: Uint8Array; readonly publicKey: Uint8Array };
  readonly salt?: Uint8Array;
}): Buffer => {
  const uaPublic = fromB64url(input.p256dh);
  const authSecret = fromB64url(input.auth);
  const ecdh = createECDH("prime256v1");
  if (input.serverKey === undefined) ecdh.generateKeys();
  else ecdh.setPrivateKey(input.serverKey.privateKey);
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);

  const salt = input.salt === undefined ? randomBytes(16) : Buffer.from(input.salt);
  const prk = hmac(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);

  // One record: the payload, then the last-record delimiter.
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(input.payload), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
};

export interface PushTarget {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export type PushOutcome = "sent" | "gone" | "failed";

/** Sends one push. `gone`: the subscription no longer exists and should be forgotten. */
export const sendPush = async (input: {
  readonly target: PushTarget;
  readonly keys: VapidKeys;
  readonly subject: string;
  readonly payload: unknown;
  readonly nowSeconds: number;
  readonly fetchImpl?: typeof fetch;
}): Promise<PushOutcome> => {
  const body = encryptPayload({
    payload: Buffer.from(JSON.stringify(input.payload)),
    p256dh: input.target.keys.p256dh,
    auth: input.target.keys.auth,
  });
  const response = await (input.fetchImpl ?? fetch)(input.target.endpoint, {
    method: "POST",
    headers: {
      authorization: vapidAuthorization({
        keys: input.keys,
        endpoint: input.target.endpoint,
        subject: input.subject,
        nowSeconds: input.nowSeconds,
      }),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(24 * 60 * 60),
      urgency: "high",
      topic: "t3-inbox",
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404 || response.status === 410) return "gone";
  return response.ok ? "sent" : "failed";
};
