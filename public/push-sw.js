// Sacramento Senior Care — phone notifications (Web Push).
//
// Registered by src/lib/calendarPush.js at its own scope "/push-sw/", so it never
// replaces the /sw.js kill switch at "/" and controls no CRM page. It has no
// fetch handler and keeps no cache: it only shows a notification when the CRM's
// calendar-push function sends one, and opens the page it names (the calendar
// or Tasks) when it is tapped.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function sameOriginPath(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/my-calendar";
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "CRM reminder";
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === "string" ? data.body : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    icon: "/icon-source.png",
    badge: "/icon-source.png",
    data: { url: sameOriginPath(data.url) },
  }));
});

// This worker controls no page (its scope is /push-sw/), so it cannot move an open
// CRM window; it opens a new window on the page of the reminder instead.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(sameOriginPath(event.notification.data && event.notification.data.url), self.location.origin).href;
  event.waitUntil(self.clients.openWindow(url));
});
