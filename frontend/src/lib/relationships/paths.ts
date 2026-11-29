/**
 * 組織階層ノードの full_path（`A/B/C`）をユーザー単位で一括計算する。
 *
 * 既存 FastAPI は `Relationship.get_full_path()` で祖先を1件ずつ辿るため N+1 になる。
 * ここでは全件を1クエリで読み、親チェーンをたどって組み立てる（結果は同じ）。
 */
import { eq } from "drizzle-orm";
import { relationships } from "@/db/schema";
import { getDb } from "@/lib/db/client";

type Row = { id: number; parentId: number | null; name: string };

export function buildPaths(rows: Row[]): Map<number, string> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const paths = new Map<number, string>();
  const build = (id: number, seen: Set<number>): string => {
    const cached = paths.get(id);
    if (cached !== undefined) return cached;
    const row = byId.get(id);
    if (!row || seen.has(id)) return "";
    seen.add(id);
    const parent = row.parentId !== null ? build(row.parentId, seen) : "";
    const path = parent ? `${parent}/${row.name}` : row.name;
    paths.set(id, path);
    return path;
  };
  for (const row of rows) build(row.id, new Set());
  return paths;
}

/** ユーザーの全 Relationship から `id → full_path` を作る。 */
export async function relationshipPaths(
  userId: number,
): Promise<Map<number, string>> {
  const db = getDb();
  const rows = await db
    .select({
      id: relationships.id,
      parentId: relationships.parentId,
      name: relationships.name,
    })
    .from(relationships)
    .where(eq(relationships.userId, userId));
  return buildPaths(rows);
}
