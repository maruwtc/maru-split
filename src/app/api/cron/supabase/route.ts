import { SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/env"

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 })
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error("Scheduled Supabase check is missing the project URL or API key")
    return new Response("Supabase configuration missing", { status: 503 })
  }

  try {
    const url = new URL("/rest/v1/trips", SUPABASE_URL)
    // Send an indexed read without retrieving any trip data.
    url.search = new URLSearchParams({
      select: "id",
      id: "eq.00000000-0000-0000-0000-000000000000",
      limit: "1",
    }).toString()

    const result = await fetch(url, {
      headers: { apikey: SUPABASE_KEY },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (result.ok) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
    }

    console.error("Scheduled Supabase check failed", result.status)
  } catch {
    console.error("Scheduled Supabase check could not reach the Data API")
  }

  return new Response("Supabase check failed", { status: 502 })
}
