import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveryTasks } from "@/db/schema";
import { parseTrackingToken } from "@/lib/crypto";
import { clientIp, rateLimit } from "@/lib/http";
import { customerView } from "@/modules/marketplace";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public, signed-link customer tracking. Exposes no OTP, phone numbers or addresses – only coarse progress + fresh rider position. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    rateLimit(`track:${clientIp(req)}`, 60, 60_000);
  } catch {
    return NextResponse.json({ error: { code: "RATE_LIMITED" } }, { status: 429 });
  }
  const { token } = await ctx.params;
  const id = parseTrackingToken(token);
  if (!id) return NextResponse.json({ error: { code: "NOT_FOUND", message: "Tracking link is invalid" } }, { status: 404 });
  const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, id));
  if (!t) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  const v = await customerView(t, { includeOtp: false, includeCoords: true });
  return NextResponse.json({ data: { ...v, orderRef: t.orderRef, restaurantName: t.restaurantName } }, { headers: { "Cache-Control": "no-store" } });
}
