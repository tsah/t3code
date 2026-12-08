/**
 * Fork-only: this browser's Inbox push subscription. Web push needs a service worker, which needs
 * a secure origin (https, such as the server's Tailscale Serve address, or localhost). The
 * desktop app's own window cannot receive pushes; a browser or a home-screen web app can.
 */

const WORKER_URL = "/fork-inbox-sw.js";

export type PushSupport =
  | { readonly type: "supported" }
  | { readonly type: "insecure" }
  | { readonly type: "unsupported" };

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return { type: "unsupported" };
  if (!window.isSecureContext) return { type: "insecure" };
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return { type: "unsupported" };
  }
  return { type: "supported" };
}

const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
};

const toBase64url = (buffer: ArrayBuffer | null): string => {
  if (buffer === null) return "";
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(WORKER_URL, { scope: "/" });
  return navigator.serviceWorker.ready;
}

/** This browser's current subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport().type !== "supported") return null;
  const existing = await navigator.serviceWorker.getRegistration("/");
  return existing ? existing.pushManager.getSubscription() : null;
}

export interface SubscriptionPayload {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

/** Asks for permission and subscribes this browser with the server's VAPID key. */
export async function subscribe(publicKey: string): Promise<SubscriptionPayload> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications are blocked for this site.");
  const worker = await registration();
  const existing = await worker.pushManager.getSubscription();
  const subscription =
    existing ??
    (await worker.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    }));
  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: toBase64url(subscription.getKey("p256dh")),
      auth: toBase64url(subscription.getKey("auth")),
    },
  };
}

/** Unsubscribes this browser; returns the endpoint the server should forget. */
export async function unsubscribe(): Promise<string | null> {
  const subscription = await currentSubscription();
  if (subscription === null) return null;
  await subscription.unsubscribe();
  return subscription.endpoint;
}

/** What the server calls this device's subscription in its logs. */
export function deviceLabel(): string {
  return navigator.platform;
}
