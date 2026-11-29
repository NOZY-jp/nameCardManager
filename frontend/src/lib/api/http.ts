/** API 共通のレスポンス補助（FastAPI 互換の 422 / エラー整形）。 */
import { NextResponse } from "next/server";
import type { ZodError } from "zod";
import { ServiceError } from "@/lib/service-error";

export type ValidationIssue = {
  type: string;
  loc: (string | number)[];
  msg: string;
};

/** FastAPI/Pydantic 風の 422（`detail` は配列）。 */
export function validationResponse(issues: ValidationIssue[]): NextResponse {
  return NextResponse.json({ detail: issues }, { status: 422 });
}

export function zodIssues(error: ZodError, prefix = "body"): ValidationIssue[] {
  return error.issues.map((issue) => ({
    type: issue.code,
    loc: [prefix, ...issue.path],
    msg: issue.message,
  }));
}

export function queryIssue(
  field: string,
  type: string,
  msg: string,
): ValidationIssue[] {
  return [{ type, loc: ["query", field], msg }];
}

/** ServiceError を HTTP レスポンスへ（detail は文字列）。 */
export function serviceError(error: unknown): NextResponse {
  if (error instanceof ServiceError) {
    return NextResponse.json(
      { detail: error.detail },
      { status: error.status },
    );
  }
  throw error;
}

/** JSON ボディを読む。壊れていれば 422 用の issue を返す。 */
export async function readJsonBody(
  request: Request,
): Promise<
  { ok: true; body: unknown } | { ok: false; issues: ValidationIssue[] }
> {
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return {
      ok: false,
      issues: [
        { type: "json_invalid", loc: ["body"], msg: "Invalid JSON body" },
      ],
    };
  }
}
