/**
 * 所属（組織階層）のサーバー側処理（Drizzle + postgres.js）。
 *
 * 既存 FastAPI `backend/app/api/v1/endpoints/relationships.py` と同じパス・
 * レスポンス・ステータスにする。
 *
 * 注意（既存の挙動をそのまま引き継ぐ点）:
 * - `relationships` テーブルに created_at / updated_at が無いため、既存 API は
 *   **毎回 now() を返す**。互換のため同じくリクエスト時刻を返す。
 * - 子ノードを持つノードの削除は 400（子の判定は既存と同じくユーザーで絞らない）。
 * - 循環参照（自分自身・子孫を親にする）は 400 `Circular reference detected`。
 */
import { and, eq, sql } from "drizzle-orm";
import { relationships } from "@/db/schema";
import { getDb } from "@/lib/db/client";
import { ServiceError } from "@/lib/service-error";
import { isoNow } from "@/lib/time";

export type RelationshipNode = {
  id: number;
  name: string;
  parent_id: number | null;
  full_path: string;
};

export type RelationshipResponse = {
  id: number;
  name: string;
  parent_id: number | null;
  full_path: string;
  created_at: string;
  updated_at: string;
};

export type RelationshipTreeNode = RelationshipResponse & {
  children: RelationshipTreeNode[];
};

type Row = { id: number; parentId: number | null; name: string };

/**
 * 再帰 CTE の深さ上限。
 *
 * データに循環が混入してもクエリが無限に走らないようにする（異常時の保険）。
 * 通常の組織階層は数十段に収まるため 100 段で十分。
 */
export const MAX_DEPTH = 100;

async function loadRows(userId: number): Promise<Row[]> {
  const db = getDb();
  return db
    .select({
      id: relationships.id,
      parentId: relationships.parentId,
      name: relationships.name,
    })
    .from(relationships)
    .where(eq(relationships.userId, userId))
    .orderBy(relationships.id);
}

/** 親チェーンから `id → full_path` を作る（既存の get_full_path と同じ結果）。 */
export function pathsFromRows(rows: Row[]): Map<number, string> {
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

function toResponse(
  row: Row,
  paths: Map<number, string>,
  now = isoNow(),
): RelationshipResponse {
  return {
    id: row.id,
    name: row.name,
    parent_id: row.parentId,
    full_path: paths.get(row.id) ?? row.name,
    created_at: now,
    updated_at: now,
  };
}

async function assertOwned(userId: number, id: number): Promise<Row> {
  const db = getDb();
  const rows = await db
    .select({
      id: relationships.id,
      parentId: relationships.parentId,
      name: relationships.name,
    })
    .from(relationships)
    .where(and(eq(relationships.id, id), eq(relationships.userId, userId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new ServiceError(404, "Relationship not found");
  return row;
}

/** `GET /relationships` — ルートノードのみ（配列・id 昇順）。 */
export async function listRoots(
  userId: number,
): Promise<RelationshipResponse[]> {
  const rows = await loadRows(userId);
  const paths = pathsFromRows(rows);
  const now = isoNow();
  return rows
    .filter((row) => row.parentId === null)
    .map((row) => toResponse(row, paths, now));
}

type TreeRow = {
  id: number;
  parent_id: number | null;
  name: string;
  name_path: string[];
};

/**
 * `GET /relationships/tree` — 再帰 CTE で親子を1クエリで取り、ネスト構造にする。
 *
 * ルートは「parent_id が NULL」または「親が同一ユーザーに存在しない」ノード
 * （既存 FastAPI の `_build_tree` と同じ判定）。兄弟の順序は id 昇順。
 */
export async function buildTree(
  userId: number,
): Promise<RelationshipTreeNode[]> {
  const db = getDb();
  const result = await db.execute(sql`
    WITH RECURSIVE tree AS (
      SELECT r.id,
             r.parent_id,
             r.name,
             0 AS depth,
             ARRAY[r.id] AS id_path,
             ARRAY[r.name]::text[] AS name_path
      FROM relationships r
      WHERE r.user_id = ${userId}
        AND (
          r.parent_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM relationships p
            WHERE p.id = r.parent_id AND p.user_id = ${userId}
          )
        )
      UNION ALL
      SELECT c.id,
             c.parent_id,
             c.name,
             t.depth + 1,
             t.id_path || c.id,
             t.name_path || c.name::text
      FROM relationships c
      JOIN tree t ON c.parent_id = t.id
      WHERE c.user_id = ${userId}
        AND NOT c.id = ANY(t.id_path)
        AND t.depth < ${MAX_DEPTH}
    )
    SELECT id, parent_id, name, name_path
    FROM tree
    ORDER BY id_path
  `);
  const rows = result as unknown as TreeRow[];
  const now = isoNow();
  const byId = new Map<number, RelationshipTreeNode>();

  for (const row of rows) {
    byId.set(Number(row.id), {
      id: Number(row.id),
      name: row.name,
      parent_id: row.parent_id === null ? null : Number(row.parent_id),
      full_path: row.name_path.join("/"),
      children: [],
      created_at: now,
      updated_at: now,
    });
  }

  const roots: RelationshipTreeNode[] = [];
  for (const row of rows) {
    const node = byId.get(Number(row.id));
    if (!node) continue;
    const parentId = row.parent_id === null ? null : Number(row.parent_id);
    const parent = parentId === null ? undefined : byId.get(parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/** `POST /relationships`（201）。 */
export async function createRelationship(
  userId: number,
  input: { name: string; parent_id: number | null },
): Promise<RelationshipResponse> {
  if (!input.name || !input.name.trim()) {
    throw new ServiceError(422, "Name must not be empty");
  }
  const db = getDb();
  if (input.parent_id !== null) {
    const rows = await db
      .select({ id: relationships.id })
      .from(relationships)
      .where(
        and(
          eq(relationships.id, input.parent_id),
          eq(relationships.userId, userId),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new ServiceError(400, "Invalid parent_id");
  }

  const inserted = await db
    .insert(relationships)
    .values({ userId, name: input.name, parentId: input.parent_id })
    .returning({
      id: relationships.id,
      parentId: relationships.parentId,
      name: relationships.name,
    });
  const row = inserted[0];
  const paths = pathsFromRows(await loadRows(userId));
  return toResponse(row, paths);
}

/** `GET /relationships/{id}` */
export async function getRelationship(
  userId: number,
  id: number,
): Promise<RelationshipResponse> {
  const row = await assertOwned(userId, id);
  const paths = pathsFromRows(await loadRows(userId));
  return toResponse(row, paths);
}

/** drizzle のトランザクションハンドラ型。 */
type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * `newParentId` が `id` の子孫か（循環参照の検出）。
 *
 * データに循環が混入していても止まるよう、**パス配列で再訪を防ぎ・深さを制限**する
 * （例: A↔B が循環していると素の UNION ALL は終わらない）。
 */
async function isDescendant(
  tx: Tx,
  userId: number,
  id: number,
  newParentId: number,
): Promise<boolean> {
  const result = await tx.execute(sql`
    WITH RECURSIVE descendants AS (
      SELECT r.id, ARRAY[r.id] AS path
      FROM relationships r
      WHERE r.parent_id = ${id} AND r.user_id = ${userId}
      UNION ALL
      SELECT c.id, d.path || c.id
      FROM relationships c
      JOIN descendants d ON c.parent_id = d.id
      WHERE c.user_id = ${userId}
        AND NOT c.id = ANY(d.path)
        AND array_length(d.path, 1) < ${MAX_DEPTH}
    )
    SELECT id FROM descendants WHERE id = ${newParentId} LIMIT 1
  `);
  return (result as unknown as Array<{ id: number }>).length > 0;
}

/**
 * `PATCH /relationships/{id}`（未指定のフィールドは変更しない）。
 *
 * チェック（子孫判定・親の所有）と UPDATE を**同一トランザクション**で行い、
 * 先頭でユーザー単位のアドバイザリロックを取って**所属の更新を直列化**する。
 * これがないと「A.parent=B」と「B.parent=A」の同時 PATCH が両方とも
 * 「相手は子孫でない」と判定して循環を作れる（実測で再現した）。
 * ロックは `pg_advisory_xact_lock` なのでトランザクション終了で自動解放される（DDL 不要）。
 */
export async function updateRelationship(
  userId: number,
  id: number,
  patch: { name?: string; parent_id?: number | null },
): Promise<RelationshipResponse> {
  const db = getDb();
  return db.transaction(async (tx) => {
    // 第1キーは固定の名前空間、第2キーがユーザー（同時実行をユーザー単位で直列化）
    await tx.execute(sql`SELECT pg_advisory_xact_lock(980411, ${userId}::int)`);

    const owned = await tx
      .select({
        id: relationships.id,
        parentId: relationships.parentId,
        name: relationships.name,
      })
      .from(relationships)
      .where(and(eq(relationships.id, id), eq(relationships.userId, userId)))
      .limit(1);
    const row = owned[0];
    if (!row) throw new ServiceError(404, "Relationship not found");

    const values: { name?: string; parentId?: number | null } = {};

    if ("parent_id" in patch) {
      const newParentId = patch.parent_id ?? null;
      if (newParentId !== null) {
        if (newParentId === id) {
          throw new ServiceError(400, "Circular reference detected");
        }
        if (await isDescendant(tx, userId, id, newParentId)) {
          throw new ServiceError(400, "Circular reference detected");
        }
        const parents = await tx
          .select({ id: relationships.id })
          .from(relationships)
          .where(
            and(
              eq(relationships.id, newParentId),
              eq(relationships.userId, userId),
            ),
          )
          .limit(1);
        if (!parents[0]) throw new ServiceError(400, "Invalid parent_id");
      }
      values.parentId = newParentId;
    }
    if ("name" in patch && patch.name !== undefined) {
      values.name = patch.name;
    }

    if (Object.keys(values).length > 0) {
      await tx
        .update(relationships)
        .set(values)
        .where(and(eq(relationships.id, id), eq(relationships.userId, userId)));
    }

    const rows = await tx
      .select({
        id: relationships.id,
        parentId: relationships.parentId,
        name: relationships.name,
      })
      .from(relationships)
      .where(eq(relationships.userId, userId))
      .orderBy(relationships.id);
    const paths = pathsFromRows(rows);
    return toResponse({ ...row, ...values }, paths);
  });
}

/** `DELETE /relationships/{id}`（204）。子があれば 400（既存と同じ判定）。 */
export async function deleteRelationship(
  userId: number,
  id: number,
): Promise<void> {
  await assertOwned(userId, id);
  const db = getDb();
  const children = await db
    .select({ id: relationships.id })
    .from(relationships)
    .where(eq(relationships.parentId, id))
    .limit(1);
  if (children[0]) {
    throw new ServiceError(400, "Cannot delete node with children");
  }
  await db
    .delete(relationships)
    .where(and(eq(relationships.id, id), eq(relationships.userId, userId)));
}
