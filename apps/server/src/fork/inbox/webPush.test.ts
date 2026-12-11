// oxlint-disable effecttsgo/node-builtin-import -- the test decrypts as a browser would, with node:crypto.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";

const { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } =
  NodeCrypto;

import {
  createVapidJwk,
  encryptPayload,
  sendPush,
  vapidAuthorization,
  vapidKeysFrom,
} from "./webPush.ts";

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const expand = (prk: Uint8Array, info: Uint8Array, length: number) =>
  hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

/** The browser's side of RFC 8291: what Chrome does with the body the server posts. */
const decrypt = (body: Buffer, ua: ReturnType<typeof createECDH>, authSecret: Buffer) => {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  const shared = ua.computeSecret(asPublic);
  const ikm = expand(
    hmac(authSecret, shared),
    Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]),
    32,
  );
  const prk = hmac(salt, ikm);
  const cek = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  return { recordSize, plain };
};

const subscriber = () => {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const authSecret = randomBytes(16);
  return {
    ua,
    authSecret,
    p256dh: ua.getPublicKey().toString("base64url"),
    auth: authSecret.toString("base64url"),
  };
};

describe("encryptPayload", () => {
  it("produces an aes128gcm body the subscriber decrypts back to the payload", () => {
    const sub = subscriber();
    const body = encryptPayload({
      payload: Buffer.from('{"title":"T3 Inbox"}'),
      p256dh: sub.p256dh,
      auth: sub.auth,
    });
    const { recordSize, plain } = decrypt(body, sub.ua, sub.authSecret);
    expect(recordSize).toBe(4096);
    // The payload, then the last-record delimiter.
    expect(plain.subarray(0, -1).toString()).toBe('{"title":"T3 Inbox"}');
    expect(plain.at(-1)).toBe(2);
  });

  it("uses a fresh key and salt per message", () => {
    const sub = subscriber();
    const one = encryptPayload({ payload: Buffer.from("x"), p256dh: sub.p256dh, auth: sub.auth });
    const two = encryptPayload({ payload: Buffer.from("x"), p256dh: sub.p256dh, auth: sub.auth });
    expect(one.subarray(0, 86).equals(two.subarray(0, 86))).toBe(false);
  });
});

describe("vapidAuthorization", () => {
  it("signs an ES256 JWT for the push service's origin that the public key verifies", () => {
    const keys = vapidKeysFrom(createVapidJwk());
    const header = vapidAuthorization({
      keys,
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      subject: "mailto:test@example.com",
      nowSeconds: 1_000,
    });
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, publicKey] = match ?? [];
    expect(publicKey).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_000 + 12 * 60 * 60,
      sub: "mailto:test@example.com",
    });
    const raw = Buffer.from(publicKey ?? "", "base64url");
    const key = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(1, 33).toString("base64url"),
        y: raw.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature ?? "", "base64url"),
      ),
    ).toBe(true);
  });
});

describe("sendPush", () => {
  it("posts the encrypted body with the Web Push headers, and reports a gone subscription", async () => {
    const sub = subscriber();
    const keys = vapidKeysFrom(createVapidJwk());
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (status: number) =>
      (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status });
      }) as unknown as typeof fetch;
    const target = {
      endpoint: "https://push.example/abc",
      keys: { p256dh: sub.p256dh, auth: sub.auth },
    };
    const base = {
      target,
      keys,
      subject: "mailto:a@example.com",
      nowSeconds: 1,
      payload: { a: 1 },
    };

    expect(await sendPush({ ...base, fetchImpl: fake(201) })).toBe("sent");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.authorization).toMatch(/^vapid t=/);
    const { plain } = decrypt(
      Buffer.from(calls[0]?.init.body as Uint8Array),
      sub.ua,
      sub.authSecret,
    );
    expect(JSON.parse(plain.subarray(0, -1).toString())).toEqual({ a: 1 });

    expect(await sendPush({ ...base, fetchImpl: fake(410) })).toBe("gone");
    expect(await sendPush({ ...base, fetchImpl: fake(500) })).toBe("failed");
  });
});
