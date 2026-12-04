import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The app is opened from both localhost and 127.0.0.1 during local development.
  // Next 16 blocks its dev resources (HMR, chunks) for unknown cross-origins,
  // which leaves client components stuck on their server-rendered splash screen.
  allowedDevOrigins: ["localhost", "127.0.0.1"],
};

export default nextConfig;
