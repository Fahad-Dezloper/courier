import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * `next build` and `next dev` write to the same `.next` directory, and a
   * build run while the dev server is up corrupts it. Setting NEXT_DIST_DIR
   * lets a production build be checked without taking the dev server down:
   *
   *     NEXT_DIST_DIR=.next-build npm run build
   *
   * Vercel does not set it, so deployments build to `.next` as normal.
   */
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
