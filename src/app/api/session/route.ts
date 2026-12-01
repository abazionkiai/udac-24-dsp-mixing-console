import { NextResponse } from "next/server"
import { z } from "zod"
import { guardApiMutation } from "@/lib/apiGuard"
import { db } from "@/lib/db"
import { ensureSeedData } from "@/lib/seed"

export const dynamic = "force-dynamic"

function tryParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const postSessionSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  state: z
    .unknown()
    .refine((v) => typeof v === "object" && v !== null && !Array.isArray(v), {
      message: "state must be a JSON object",
    }),
})

export async function GET() {
  try {
    await ensureSeedData()
    const session = await db.engineSession.upsert({
      where: { id: "main" },
      update: {},
      create: { id: "main", state: "{}" },
    })
    return NextResponse.json({
      session: {
        ...session,
        state: tryParseJson<unknown>(session.state, null),
      },
    })
  } catch (error) {
    console.error("GET /api/session failed:", error)
    return NextResponse.json({ error: "Failed to load session" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const blocked = guardApiMutation(req)
  if (blocked) return blocked
  try {
    const body: unknown = await req.json().catch(() => null)
    const parsed = postSessionSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid session payload", issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { name, state } = parsed.data
    const stateJson = JSON.stringify(state)

    const session = await db.engineSession.upsert({
      where: { id: "main" },
      update: {
        ...(name !== undefined ? { name } : {}),
        state: stateJson,
        revision: { increment: 1 },
      },
      create: {
        id: "main",
        name: name ?? "Default Session",
        state: stateJson,
        revision: 1,
      },
    })

    return NextResponse.json({
      session: {
        ...session,
        state: tryParseJson<unknown>(session.state, null),
      },
    })
  } catch (error) {
    console.error("POST /api/session failed:", error)
    return NextResponse.json({ error: "Failed to save session" }, { status: 500 })
  }
}
