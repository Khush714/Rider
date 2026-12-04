import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { tick } from "@/modules/worker";

export const dynamic = "force-dynamic";

/** External scheduler hook. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`; generic schedulers can use `x-cron-secret`. */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const given = req.headers.get("x-cron-secret") || bearer;
  if (!secret || !safeEqual(secret, given)) return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
  await tick();
  return NextResponse.json({ data: { ok: true } });
}
