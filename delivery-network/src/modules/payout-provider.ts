import { z } from "zod";
import { E } from "@/lib/http";

const responseSchema = z.object({
  status: z.enum(["PROCESSING", "SUCCEEDED", "FAILED"]),
  reference: z.string().trim().min(1).max(120).optional(),
  message: z.string().max(300).optional(),
});

export type ProviderPayoutResult = z.infer<typeof responseSchema>;

export function payoutProviderConfigured() {
  return !!process.env.PAYOUT_PROVIDER_URL?.trim() && !!process.env.PAYOUT_PROVIDER_TOKEN?.trim();
}

function providerUrl() {
  const raw = process.env.PAYOUT_PROVIDER_URL?.trim();
  const token = process.env.PAYOUT_PROVIDER_TOKEN?.trim();
  if (!raw || !token) throw E.unavailable("PAYOUT_PROVIDER_NOT_CONFIGURED", "Configure the payout provider URL and token, or use the manual bank-transfer workflow");

  let url: URL;
  try { url = new URL(raw); } catch { throw E.unavailable("PAYOUT_PROVIDER_CONFIG_INVALID", "PAYOUT_PROVIDER_URL must be an absolute URL"); }
  const localHttp = process.env.SAVOUR_ENV === "development" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !localHttp) || url.search || url.hash) {
    throw E.unavailable("PAYOUT_PROVIDER_CONFIG_INVALID", "PAYOUT_PROVIDER_URL must use HTTPS and cannot include a query or fragment");
  }
  return { url, token };
}

export async function submitOrCheckProviderPayout(input: {
  payoutId: string;
  amountPaise: number;
  accountHolder: string;
  accountNumber: string;
  ifsc: string;
  checkStatus: boolean;
}): Promise<ProviderPayoutResult> {
  const { url, token } = providerUrl();
  const target = input.checkStatus ? new URL(encodeURIComponent(input.payoutId), `${url.toString().replace(/\/+$/, "")}/`) : url;
  const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
  if (!input.checkStatus) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = input.payoutId;
  }

  let response: Response;
  try {
    response = await fetch(target, {
      method: input.checkStatus ? "GET" : "POST",
      headers,
      signal: AbortSignal.timeout(12_000),
      ...(input.checkStatus ? {} : { body: JSON.stringify({
        idempotencyKey: input.payoutId,
        amountPaise: input.amountPaise,
        currency: "INR",
        accountHolder: input.accountHolder,
        accountNumber: input.accountNumber,
        ifsc: input.ifsc,
      }) }),
    });
  } catch {
    throw E.unavailable("PAYOUT_PROVIDER_UNREACHABLE", "Payout provider could not be reached; the transfer may still be processing. Check status before retrying");
  }
  if (!response.ok) throw E.unavailable("PAYOUT_PROVIDER_FAILED", `Payout provider returned HTTP ${response.status}; check provider status before retrying`);

  let payload: unknown;
  try { payload = await response.json(); } catch { throw E.unavailable("PAYOUT_PROVIDER_INVALID_RESPONSE", "Payout provider returned invalid JSON; check provider status before retrying"); }
  const parsed = responseSchema.safeParse(payload);
  if (!parsed.success) throw E.unavailable("PAYOUT_PROVIDER_INVALID_RESPONSE", "Payout provider response does not match the configured payout contract");
  return parsed.data;
}
