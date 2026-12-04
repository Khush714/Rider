import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { tick } from "@/modules/worker";

export const dynamic = "force-dynamic";

/** Optional external scheduler hook (use with DISABLE_EMBEDDED_WORKER=true). */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("x-cron-secret") ?? "";
  if (!secret || !safeEqual(secret, given)) return NextResponse.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
  await tick();
  return NextResponse.json({ data: { ok: true } });
}
