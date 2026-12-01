import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeedData } from "@/lib/seed";

/**
 * API health + content inventory. Real database probe — no static payloads.
 */
export async function GET() {
  try {
    await ensureSeedData();
    const [eqPresets, scenes] = await Promise.all([
      db.eqPreset.count(),
      db.scene.count(),
    ]);
    return NextResponse.json({
      ok: true,
      service: "udac-api",
      database: "connected",
      eqPresets,
      scenes,
      time: new Date().toISOString(),
    });
  } catch (e) {
    console.error("GET /api health check failed:", e);
    return NextResponse.json(
      { ok: false, service: "udac-api", database: "unavailable" },
      { status: 500 }
    );
  }
}
