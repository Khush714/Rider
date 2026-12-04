import "dotenv/config";

// Integration tests NEVER touch the application database: they run against a dedicated database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/app_test";
process.env.SAVOUR_ENV = "test";
process.env.ALLOW_DEV_OTP = "true";
process.env.MARKETPLACE_WEBHOOK_SECRET ??= "test-marketplace-secret-0123456789";
process.env.MERCHANT_API_SECRET ??= "test-merchant-secret-0123456789ab";
process.env.SESSION_PEPPER ??= "test-session-pepper-0123456789";
process.env.DATA_ENCRYPTION_KEY ??= "test-data-encryption-key-0123456789";
process.env.DELIVERY_OTP_SECRET ??= "test-delivery-otp-secret-0123456789";
process.env.TRACKING_LINK_SECRET ??= "test-tracking-link-secret-0123456789";
process.env.ADMIN_BOOTSTRAP_EMAIL ??= "ops@savour.local";
process.env.ADMIN_BOOTSTRAP_PASSWORD ??= "test-admin-password";
// Push is intentionally unconfigured in tests: the outbox records NOT_CONFIGURED.
delete process.env.FCM_PROJECT_ID;
delete process.env.FCM_CLIENT_EMAIL;
delete process.env.FCM_PRIVATE_KEY;
