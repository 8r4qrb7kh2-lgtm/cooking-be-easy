"use client";

import { useEffect } from "react";

// The viewport tag in app/layout.tsx stops focus zoom everywhere and pinch zoom
// inside the iOS app's web view, but Mobile Safari (and the site saved to the
// home screen) ignores `user-scalable=no` for pinches. Cancelling the
// two-finger gesture here closes that gap, so the page always stays fitted to
// the screen. Double-tap zoom is handled in CSS with `touch-action`.
export default function DisableZoom() {
  useEffect(() => {
    const block = (event: Event) => event.preventDefault();

    const blockPinch = (event: TouchEvent) => {
      if (event.touches.length > 1) event.preventDefault();
    };

    // Safari's proprietary pinch events.
    const gestureEvents = ["gesturestart", "gesturechange", "gestureend"];
    for (const name of gestureEvents) {
      document.addEventListener(name, block, { passive: false });
    }
    document.addEventListener("touchmove", blockPinch, { passive: false });

    return () => {
      for (const name of gestureEvents) {
        document.removeEventListener(name, block);
      }
      document.removeEventListener("touchmove", blockPinch);
    };
  }, []);

  return null;
}
