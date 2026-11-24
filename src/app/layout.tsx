import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "UDAC · Universal Digital Audio Console",
  description:
    "Professional software audio console: one real-time engine, one authoritative signal graph, 31-band main EQ reproducible to multi channels, crossover, dynamics, routing, analysis and scene management.",
  keywords: ["digital audio console", "31 band EQ", "graphic equalizer", "crossover", "DSP", "live sound"],
  authors: [{ name: "UDAC Engineering" }],
  icons: {
    // ONE identity everywhere: browser tab, PWA install, desktop app, installer
    icon: [
      { url: "/udac-icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "48x48" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0d11",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-[#0b0d11] text-[#e8eaf0]`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
