import { ApiError, log } from "@/lib/http";

export type SmsResult = { delivered: "provider" | "dev-log"; devCode?: string };

/** Dev delivery is only possible when SAVOUR_ENV != production AND ALLOW_DEV_OTP=true. */
export function devOtpAllowed() {
  return process.env.SAVOUR_ENV !== "production" && process.env.ALLOW_DEV_OTP === "true";
}

export function smsConfigured() {
  return process.env.SMS_PROVIDER === "msg91" && !!process.env.MSG91_AUTH_KEY && !!process.env.MSG91_TEMPLATE_ID;
}

/**
 * Provider abstraction. MSG91 Flow API adapter is implemented; it requires external activation:
 * MSG91 account, DLT-registered sender + template (India), then MSG91_AUTH_KEY / MSG91_TEMPLATE_ID.
 * `variable` is passed as the template variable named by MSG91_OTP_VAR (default "OTP").
 */
export async function sendSms(phoneE164: string, variable: string, kind: "OTP" | "TEXT" = "OTP"): Promise<SmsResult> {
  if (smsConfigured()) {
    const res = await fetch("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { authkey: process.env.MSG91_AUTH_KEY!, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        template_id: process.env.MSG91_TEMPLATE_ID,
        short_url: "0",
        recipients: [{ mobiles: phoneE164.replace("+", ""), [process.env.MSG91_OTP_VAR || "OTP"]: variable }],
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      log("error", "sms.provider_failed", { provider: "msg91", status: res.status });
      throw new ApiError(502, "SMS_PROVIDER_ERROR", "Could not send SMS. Please try again.");
    }
    return { delivered: "provider" };
  }
  if (devOtpAllowed() && kind === "OTP") {
    log("warn", "sms.dev_delivery", { note: "SMS provider not configured; OTP returned to client (development only)" });
    return { delivered: "dev-log", devCode: variable };
  }
  throw new ApiError(503, "SMS_NOT_CONFIGURED", "SMS provider is not configured. Set SMS_PROVIDER=msg91 with MSG91_AUTH_KEY and MSG91_TEMPLATE_ID.");
}
