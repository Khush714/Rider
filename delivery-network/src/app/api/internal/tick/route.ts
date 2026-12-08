import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { tick } from "@/modules/worker";

export const dynamic = "force-dynamic";

async function handleTick(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "").trim();
  const given = req.headers.get("x-cron-secret")?.trim() || bearer;

  if (!secret || !safeEqual(secret, given)) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED" } },
      { status: 401 },
    );
  }

  await tick();

  return NextResponse.json({ data: { ok: true } });
}

/** Vercel Cron invokes GET. */
export async function GET(req: NextRequest) {
  return handleTick(req);
}

/** Retained for existing external scheduler integrations. */
export async function POST(req: NextRequest) {
  return handleTick(req);
}
