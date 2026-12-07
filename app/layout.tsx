import type { Metadata, Viewport } from "next";
import "./globals.css";
import AuthProvider from "@/components/AuthProvider";
import Navigation from "@/components/Navigation";
import MainContainer from "@/components/MainContainer";
import RatingPrompt from "@/components/RatingPrompt";
import DisableZoom from "@/components/DisableZoom";

export const metadata: Metadata = {
  title: "Cooking be easy",
  description: "Plan your meals, build your grocery list",
  icons: {
    icon: "/icon.png",
    shortcut: "/icon.png",
    apple: "/apple-icon.png",
  },
  appleWebApp: {
    capable: true,
    title: "Cooking be easy",
    statusBarStyle: "default",
  },
};

// `viewport-fit: cover` lets the page paint edge to edge on an iPhone, which is
// what the native shell in `ios/` wants — the pieces that would otherwise sit
// under the notch or the home indicator pad themselves with env(safe-area-*).
//
// Zoom is off everywhere: this is an app, not a document. Without the scale cap
// iOS zooms in whenever a small-text input is focused and leaves the page cut
// off on the sides with a horizontal scroll. The native shell patches
// `maximum-scale` in after load, but React owns this tag and can render it
// again without the patch, so the cap has to live here. WKWebView honours
// `user-scalable=no` for pinches too; Mobile Safari ignores it, which is what
// components/DisableZoom.tsx is for.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#f6faf6",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-app">
        <DisableZoom />
        <AuthProvider>
          <Navigation />
          <MainContainer>{children}</MainContainer>
          <RatingPrompt />
        </AuthProvider>
      </body>
    </html>
  );
}
