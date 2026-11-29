import { NextResponse } from "next/server";
import { serviceError } from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { exportJson } from "@/lib/transfer/export";

/** GET /api/v1/export/json（全件 JSON・既存と同じキー構成） */
export async function GET(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  try {
    return NextResponse.json(await exportJson(user.id));
  } catch (error) {
    return serviceError(error);
  }
}
