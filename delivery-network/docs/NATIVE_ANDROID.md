# Native Android rider app & push notifications

The native rider app is a Capacitor shell around the existing `/rider` PWA. It reuses the
same login, APIs, dispatch and UI. Native code adds:

- FCM push registration and a `savour_orders` Android notification channel.
- A foreground location service (`@capgo/background-geolocation`) that keeps GPS running
  with the screen off and posts points directly to `/api/rider/location`.
- A device-token store (`rider_push_tokens`) and an FCM sender for the `PUSH` notification outbox.

This machine has no JDK/Android SDK, so the Android project is generated and configured but
**no signed APK/AAB has been built or device-tested here**.

## 1. Local development

1. Start the platform from this directory and make it reachable from the phone:

   ```bash
   npm run dev -- -H 0.0.0.0
   ```

2. Find the machine's LAN IP (for example `192.168.1.10`) and set it in `.env.local`:

   ```env
   CAPACITOR_SERVER_URL=http://192.168.1.10:3000/rider
   ```

   Use HTTPS/public URL for anything beyond a trusted local network.

3. Sync and open Android Studio:

   ```bash
   npm run android:sync
   npm run android:build
   npm run android:open
   ```

4. The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Install/run the
   `app` configuration on a device/emulator. The app loads the live `/rider` UI.
   Demo login: `9876543210`, then use the development code shown in the OTP screen.

`android:sync` reads `CAPACITOR_SERVER_URL` from the environment or `.env.local` and writes it
into `capacitor.config.json`. Re-run it whenever the URL changes.

### Demo GPS caveat

`NEXT_PUBLIC_DEMO_GPS=21.7051,72.9959` is needed for the local Bharuch demo because the seed
offers are in Bharuch. While it is set, the native foreground tracker is intentionally **not**
started, so the PWA demo fix is used. To test real background GPS, remove/comment that variable,
restart Next, and test from inside the Bharuch service area (or seed an offer near your location).

## 2. Firebase / FCM setup

### Android app

1. Create a Firebase project and add an Android app with package `app.savour.rider`.
2. Download `google-services.json` into `android/app/google-services.json`.
   Use `google-services.example.json` as a shape reference. This file is gitignored.
3. Rebuild the app. Capacitor applies the Google Services plugin only when that file exists.

### Server credentials

Create a Firebase service account with Cloud Messaging access and set these in `.env.local`
(or the deployment environment):

```env
FCM_PROJECT_ID=your-firebase-project-id
FCM_CLIENT_EMAIL=firebase-adminsdk-xxxx@your-firebase-project-id.iam.gserviceaccount.com
FCM_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

Keep the private key server-side only. In `.env.local`, literal `\n` sequences are converted to
real newlines by `src/modules/push.ts`. Restart the backend after changing these values.

Optional kill switch in `delivery_config`:

```sql
INSERT INTO delivery_config (key, value, updated_by)
VALUES ('push', '{"enabled": true}'::jsonb, 'admin')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by;
```

Set `"enabled": false` to keep push rows queued but pause sends.

## 3. Verified flow

1. Rider logs in; Capacitor requests notification permission, calls `PushNotifications.register()`,
   and posts the FCM token to `POST /api/rider/push/token`.
2. Any transaction that calls `notify()` with a rider `PUSH` channel inserts a row into
   `delivery_notifications` (see `DEFAULT_NOTIFICATION_POLICY` in `src/modules/core.ts`).
3. The worker (`processNotifications`) sends it via FCM HTTP v1 using `firebase-admin`.
4. Successful sends mark the row `SENT`; tokens FCM reports invalid are deleted; no-token/no-credential
   cases are marked `NOT_CONFIGURED` and remain visible in the admin System view.
5. Foreground service posts location points natively with the rider bearer token; the API accepts
   either the web `{points:[...]}` batch or a single native Location object.
6. Tapping a push fires `pushNotificationActionPerformed`; the app refreshes home/current offer.

Useful checks:

```bash
curl http://127.0.0.1:3000/api/health
curl -X POST http://127.0.0.1:3000/api/internal/tick -H "x-cron-secret: $CRON_SECRET"
```

Inspect tokens/outbox:

```sql
SELECT rider_id, platform, last_seen_at, failure_count FROM rider_push_tokens;
SELECT id, kind, channel, status, last_error FROM delivery_notifications ORDER BY id DESC LIMIT 20;
```

## 4. Release build

- Install Android Studio, JDK 21 and Android SDK 37 (Capacitor 9 defaults).
- Open `android/` in Android Studio.
- For a debug package, run `npm run android:build` after `npm run android:sync`; the command uses the platform-specific Gradle wrapper.
- Run **Build > Generate Signed App Bundle / APK** with a keystore held outside the repo.
- Distribution: Play internal testing → closed testing → production.
- For Play upload, declare the foreground location service and include an in-app disclosure
  (the rider UI already shows the location disclosure before going online).
- Battery optimisation OEM behaviour and screen-off reliability must still be measured on real
  low-end devices.

## 5. What is not done here

- No JDK/Android SDK in this environment: no APK/AAB was compiled or signed.
- No real FCM project credentials: push code is implemented but not exercised against live FCM.
- No real-device battery/background-location test has been run.
- Local demo GPS mode deliberately disables native tracking (see above).
