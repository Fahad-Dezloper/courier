import type { MetadataRoute } from "next";
import { SITE_DESCRIPTION } from "@/lib/site";

/**
 * Served at /manifest.webmanifest.
 *
 * Courier is a thing you open from a link someone sent you, not an app you
 * install — but a payment surface saved to a phone's home screen should open
 * without a browser's address bar sitting over it, so `standalone` it is.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Courier · send money by link",
    short_name: "Courier",
    description: SITE_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    // matches the dark theme-color in layout.tsx, so the splash does not flash
    background_color: "#0a0a0a",
    theme_color: "#0a0a0a",
    categories: ["finance", "utilities"],
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // Android crops to its own shape; this one keeps the mark inside the
      // safe circle so the crop never clips it.
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
