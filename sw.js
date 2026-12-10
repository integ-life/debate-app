/* Integ-Chat push-only Service Worker. Keep this stable URL available if PWA
 * support is ever retired; installed clients need it in order to unregister. */
const WORKER_VERSION = "integ-chat-push-v2";
// Android draws the badge in the status bar (and on a paired watch) from its
// alpha channel only: a full-colour square icon would show as a white block.
const BADGE = "/pwa/badge-96.png";
const ICON = "/pwa/icon-192.png";

self.addEventListener("install", () => {
  // No fetch interception or precache means this worker is compatible with
  // every current page generation and can activate immediately.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function safeTarget(candidate) {
  try {
    const parsed = new URL(typeof candidate === "string" ? candidate : "/#/", self.location.origin);
    if (parsed.origin === self.location.origin) return parsed.href;
  } catch {
    // Keep the safe home target.
  }
  return self.location.origin + "/#/";
}

async function sameOriginWindows() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.filter((client) => {
    try {
      return new URL(client.url).origin === self.location.origin;
    } catch {
      return false;
    }
  });
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() || {};
  } catch {
    payload = {};
  }
  const title = typeof payload.title === "string" && payload.title ? payload.title : "Integ-Chat";
  const body = typeof payload.body === "string" && payload.body ? payload.body : "你有一条新消息";
  const tag = typeof payload.tag === "string" && payload.tag ? payload.tag : "integ-chat-message";
  const target = safeTarget(payload.url);
  event.waitUntil((async () => {
    // Someone looking at the app right now gets the in-app update (badges,
    // unread line) instead of a system banner on top of it — Slack behaves the
    // same. Chrome does not require a notification while a window of this
    // origin is visible, so skipping here never triggers its generic
    // "updated in the background" message. Test pushes always show.
    if (payload.kind !== "test") {
      const windows = await sameOriginWindows();
      const active = windows.find((client) => client.focused && client.visibilityState === "visible");
      if (active) {
        active.postMessage({ type: "integ-chat-push", payload });
        return;
      }
    }
    const sentAt = Date.parse(payload.sent_at || "");
    await self.registration.showNotification(title, {
      body,
      tag,
      icon: ICON,
      badge: BADGE,
      // A new message in the same conversation should buzz the phone/watch
      // again even if an older one with the same tag is still shown.
      renotify: true,
      vibrate: [120, 60, 120],
      timestamp: Number.isFinite(sentAt) ? sentAt : Date.now(),
      data: { url: target, workerVersion: WORKER_VERSION },
    });
    if ("setAppBadge" in self.navigator) {
      const shown = await self.registration.getNotifications().catch(() => []);
      await self.navigator.setAppBadge(Math.max(1, shown.length)).catch(() => undefined);
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = safeTarget(event.notification.data?.url);
    const remaining = await self.registration.getNotifications().catch(() => []);
    if (!remaining.length && "clearAppBadge" in self.navigator) {
      await self.navigator.clearAppBadge().catch(() => undefined);
    }
    const windows = await sameOriginWindows();
    // Prefer the window the person used last (focused, then visible).
    const client = windows.find((item) => item.focused) ||
      windows.find((item) => item.visibilityState === "visible") ||
      windows[0];
    if (!client) return self.clients.openWindow(target);
    // focus() must run while the click still counts as a user gesture.
    await client.focus().catch(() => undefined);
    // The app uses hash routes, so a navigation to the target only changes
    // the hash and keeps the open session. navigate() is only allowed on a
    // client this worker controls; otherwise ask the page to route itself.
    try {
      await client.navigate(target);
    } catch {
      client.postMessage({ type: "integ-chat-open", url: target });
    }
    return undefined;
  })());
});

// Push services rotate subscriptions now and then (FCM does). Re-subscribe
// with the same key so the device keeps a subscription; the next page load
// binds it to the signed-in account (pwa.ts inspectPushState).
self.addEventListener("pushsubscriptionchange", (event) => {
  const key = event.oldSubscription?.options?.applicationServerKey;
  if (!key) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .catch(() => undefined),
  );
});
