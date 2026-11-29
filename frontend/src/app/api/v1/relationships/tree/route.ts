import { NextResponse } from "next/server";
import { serviceError } from "@/lib/api/http";
import { getCurrentUser, unauthorized } from "@/lib/auth/guard";
import { buildTree } from "@/lib/relationships/service";

/** GET /api/v1/relationships/tree（再帰 CTE で親子をネスト） */
export async function GET(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  try {
    return NextResponse.json(await buildTree(user.id));
  } catch (error) {
    return serviceError(error);
  }
}
