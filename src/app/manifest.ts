import type { MetadataRoute } from "next";

/**
 * PWA manifest — the console installs from the browser with the SAME icon the
 * Windows desktop build uses (desktop/build/icon.ico is generated from the
 * identical source, scripts/make-icons.mjs).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "UDAC — Universal Digital Audio Console",
    short_name: "UDAC",
    description:
      "Professional software audio console: one real-time engine, 31-band main EQ, crossover, dynamics, routing, analysis and scene management.",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0d11",
    theme_color: "#0b0d11",
    orientation: "landscape-primary",
    categories: ["music", "audio", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
