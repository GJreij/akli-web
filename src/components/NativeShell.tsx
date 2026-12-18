"use client";

import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import { PushNotifications } from "@capacitor/push-notifications";
import { createClient } from "@/lib/supabase/client";
import { track } from "@/lib/analytics";

// Mounted once in the root layout, alongside AnalyticsTracker. No-ops
// entirely on web — every call in here is gated on isNativePlatform() so
// this file has zero effect on the site itself, only on the Capacitor-wrapped
// iOS/Android build.
export default function NativeShell() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    // Hook for the app-only CSS in globals.css (no bounce, no long-press menus).
    document.documentElement.classList.add("is-native");

    // next-pwa's service worker and the native shell are two competing
    // offline-caching layers — running both is the classic cause of "the app
    // won't show my update" bugs, so the wrapped app runs with neither: the
    // native shell has no offline cache of its own either (server.url in
    // capacitor.config.ts loads the real site fresh, same as any browser).
    navigator.serviceWorker?.getRegistrations().then((regs) => {
      regs.forEach((r) => r.unregister());
    });

    // iPhone: the page is drawn under the status bar, so globals.css pads the top
    // by the real safe-area height (--sat) and fills that strip with brand green.
    // Light clock/battery text reads on that green.
    if (Capacitor.getPlatform() === "ios") {
      document.documentElement.classList.add("is-ios");
      StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    }

    // The status bar is the brand's deep green, the same as the header under
    // it, so the top of the screen reads as one block. Style.Dark means LIGHT
    // text, which is what a dark bar needs.
    // (Android only for now: the iPhone's top strip is drawn differently and
    // still needs checking on a Mac, so it keeps the phone's default.)
    if (Capacitor.getPlatform() === "android") {
      const ua = navigator.userAgent;
      const androidMajor = Number(ua.match(/Android (\d+)/)?.[1] ?? 0);
      const webViewMajor = Number(ua.match(/Chrome\/(\d+)/)?.[1] ?? 0);
      if (androidMajor >= 15) {
        // Android 15+ ignores the status bar colour below and always draws the
        // app edge to edge. Two cases (see Capacitor's SystemBars plugin):
        // - WebView 140+: the page fills the screen; globals.css puts the green
        //   band under the clock (.is-android-e2e), so the clock text is light.
        // - Older WebView: Capacitor pads the page below the bar natively, and
        //   the bar shows the app window's light background, so the clock text
        //   must be dark or it is white on white.
        document.documentElement.classList.add("is-android-e2e");
        StatusBar.setStyle({ style: webViewMajor >= 140 ? Style.Dark : Style.Light }).catch(() => {});
      } else {
        // Android 14 and older: keep the page below a deep-green bar with light text.
        StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
        StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
        StatusBar.setBackgroundColor({ color: "#063330" }).catch(() => {});
      }
    }
    SplashScreen.hide().catch(() => {});

    logNotificationTap();

    // Off until Firebase (google-services.json) and the Apple push key are set
    // up in the native builds: on Android, register() without Firebase crashes
    // the whole app natively the moment the customer taps Allow, and that
    // crash can't be caught from JS. Set NEXT_PUBLIC_PUSH_ENABLED=true only
    // once a release with push configured is what customers have installed.
    if (process.env.NEXT_PUBLIC_PUSH_ENABLED === "true") startPushWhenSignedIn();
  }, []);

  return null;
}

// The phone's push address, kept until it can be saved against a signed-in
// customer (the token often arrives before the customer has logged in).
let deviceToken: string | null = null;
let savedFor: string | null = null; // user id the current token is saved under

async function saveToken(userId: string | null) {
  if (!deviceToken || savedFor === userId) return;
  const platform = Capacitor.getPlatform();
  if (platform !== "ios" && platform !== "android") return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = createClient() as any;
  if (userId) {
    const { error } = await db.rpc("register_device_token", { p_token: deviceToken, p_platform: platform });
    if (error) console.error("[push] could not save device token", error.message);
    else savedFor = userId;
  } else {
    // Signed out: stop notifications for the previous customer on this phone.
    await db.rpc("unregister_device_token", { p_token: deviceToken });
    savedFor = null;
  }
}

// Asking "Allow notifications?" on the very first screen, before the customer
// has signed in, gets more "Don't allow" answers (and a token we couldn't
// attach to anyone yet). So wait until someone is signed in.
async function startPushWhenSignedIn() {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  if (data.session) {
    registerPush();
    return;
  }
  const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
    if (!session?.user) return;
    sub.subscription.unsubscribe();
    registerPush();
  });
}

async function registerPush() {
  // Listeners first: register() can answer before the lines after it run.
  PushNotifications.addListener("registration", (token) => {
    deviceToken = token.value;
    savedFor = null;
    createClient().auth.getSession().then(({ data }) => saveToken(data.session?.user.id ?? null));
  });
  PushNotifications.addListener("registrationError", (err) => {
    console.error("[push] registration failed", err);
  });
  PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
    // A notification can carry a path like "/orders" to open when tapped.
    const path = action.notification.data?.path;
    if (typeof path === "string" && path.startsWith("/") && !path.startsWith("//")) {
      window.location.href = path;
    }
  });

  // Follow sign-in / sign-out so the token always belongs to whoever is logged in.
  createClient().auth.onAuthStateChange((event, session) => {
    if (session?.user) saveToken(session.user.id);
    else if (event === "SIGNED_OUT") saveToken(null);
  });

  const perm = await PushNotifications.checkPermissions();
  let granted = perm.receive === "granted";

  if (!granted && perm.receive !== "denied") {
    const req = await PushNotifications.requestPermissions();
    granted = req.receive === "granted";
  }
  if (!granted) return;

  await PushNotifications.register();
}

// Who taps which notification: the sender adds ?push=<push_notification_log id>&k=<kind>
// to the screen a notification opens (Android only passes that path through to us).
// Logged as "push_opened" in analytics_event; the push_notification_log row says who
// it was sent to and when, so opens ÷ sends gives each notification's tap rate.
// The two values are then taken off the address so a reload doesn't count twice.
function logNotificationTap() {
  try {
    const url = new URL(window.location.href);
    const logId = url.searchParams.get("push");
    if (!logId) return;
    track("push_opened", { log_id: Number(logId) || logId, kind: url.searchParams.get("k"), platform: Capacitor.getPlatform() }, "notification");
    url.searchParams.delete("push");
    url.searchParams.delete("k");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  } catch { /* never let analytics break the app */ }
}
