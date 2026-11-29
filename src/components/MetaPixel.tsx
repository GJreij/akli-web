"use client";

import { useEffect, useState } from "react";
import Script from "next/script";
import { usePathname } from "next/navigation";
import { Capacitor } from "@capacitor/core";
import { META_PIXEL_ID, isPixelExcludedPath, isPixelStaffPath } from "@/lib/metaPixel";

// Mounted once in the root layout (inside a Suspense).
//
// - Does nothing at all when NEXT_PUBLIC_META_PIXEL_ID is unset.
// - Never loads on excluded routes (/admin, /driver, sign-in and auth pages).
//   If someone lands on one first, the script loads the first time they reach
//   a normal page instead.
// - Skipped inside the Capacitor iOS/Android shell (which loads this same
//   site): tracking there would need Apple's ATT prompt and updated store
//   privacy labels. Web only for now.
// - PageView: the base code fires the first one, and Meta's own history-API
//   listener fires one on every client-side route change after that. Don't
//   turn that listener off (fbq.disablePushState) and fire PageView by hand
//   instead: fbevents.js only lets the first manual PageView per page load
//   through and silently drops the rest — only its history listener is
//   allowed to send repeats.
// - Because that listener reports every URL the tab moves to, the pixel must
//   not stay loaded once the tab reaches a staff route: links into /admin are
//   full page loads, and if a client-side move lands on /admin or /driver
//   anyway (e.g. a server redirect), the page reloads so the script is gone.
// - Automatic events (autoConfig) are off so the pixel doesn't scrape button
//   text / page metadata — those include kcal and macro numbers.
export default function MetaPixel() {
  const pathname = usePathname();
  const excluded = isPixelExcludedPath(pathname);
  const staff = isPixelStaffPath(pathname);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (enabled || !META_PIXEL_ID || excluded) return;
    if (Capacitor.isNativePlatform()) return;
    setEnabled(true);
  }, [enabled, excluded]);

  useEffect(() => {
    if (enabled && staff && typeof window.fbq === "function") window.location.reload();
  }, [enabled, staff]);

  if (!META_PIXEL_ID) return null;

  return (
    <>
      {enabled && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('set','autoConfig',false,${JSON.stringify(META_PIXEL_ID)});
fbq('init',${JSON.stringify(META_PIXEL_ID)});
fbq('track','PageView');`}
        </Script>
      )}
      {!excluded && (
        <noscript>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            height="1"
            width="1"
            style={{ display: "none" }}
            alt=""
            src={`https://www.facebook.com/tr?id=${encodeURIComponent(META_PIXEL_ID)}&ev=PageView&noscript=1`}
          />
        </noscript>
      )}
    </>
  );
}
