import { NextResponse } from "next/server";
import { serviceError } from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { importJson } from "@/lib/transfer/import";

/**
 * POST /api/v1/import/json（既存と同じ入力形式）
 *
 * ボディは JSON オブジェクトのみ（配列・空・壊れた JSON は 400 `Invalid JSON format`）。
 */
export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { detail: "Invalid JSON format" },
      { status: 400 },
    );
  }

  try {
    return NextResponse.json(await importJson(user.id, payload));
  } catch (error) {
    return serviceError(error);
  }
}
