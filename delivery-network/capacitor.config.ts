import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Native Android shell for the rider PWA. The web code is rebuilt into `public/rider-app`
 * and loaded from the same origin as the API, so login/session and secure cookies work.
 */
const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();

const config: CapacitorConfig = {
  appId: "app.savour.rider",
  appName: "Savour Rider",
  webDir: "public/rider-app",
  ...(serverUrl ? { server: { url: serverUrl, cleartext: true } } : {}),
  plugins: {
    BackgroundGeolocation: {
      locationLogSqlite: false,
    },
  },
  android: {
    allowMixedContent: true,
    useLegacyBridge: true,
  },
};

export default config;
