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
 *
 * 並行性:
 * - `PATCH` はユーザー単位のアドバイザリロックで直列化する（= PATCH 同士の競合を防ぐ）。
 * - `POST` は新しい行を末尾に作るだけで既存ノードの親を変えないため、循環を作れない。
 * - `DELETE` は子の存在を確認して 400 にし、中間テーブルは FK が守る。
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
 * 階層の最大段数（根を深さ 1 とする）。
 *
 * **書き込み時に必ず検証**する（POST / PATCH で `Maximum nesting depth exceeded` を返す）。
 * 再帰 CTE の停止条件（パスガード）は循環データが混入したときの保険で、
 * 書き込みで上限を守るため通常のデータでは深さ上限に達しない。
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
        -- 深さ上限は書き込み時（POST / PATCH）に検証済み。ここは循環データが
        -- 混入したときの保険で、正常なデータでは到達しない。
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
  return db.transaction(async (tx) => {
    // POST は新規行を作るだけで循環は作れないが、深さ検証を競合なく行うために
    // PATCH と同じユーザー単位のロックを取る。
    await tx.execute(sql`SELECT pg_advisory_xact_lock(980411, ${userId}::int)`);

    if (input.parent_id !== null) {
      const rows = await tx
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
      await assertDepthAllowed(tx, userId, {
        newParentId: input.parent_id,
      });
    }

    const inserted = await tx
      .insert(relationships)
      .values({ userId, name: input.name, parentId: input.parent_id })
      .returning({
        id: relationships.id,
        parentId: relationships.parentId,
        name: relationships.name,
      });
    const rows = await tx
      .select({
        id: relationships.id,
        parentId: relationships.parentId,
        name: relationships.name,
      })
      .from(relationships)
      .where(eq(relationships.userId, userId))
      .orderBy(relationships.id);
    return toResponse(inserted[0], pathsFromRows(rows));
  });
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
 * データに循環が混入していても止まるよう、**パス配列で再訪を防ぐ**。
 * 深さでは打ち切らない（打ち切ると深い階層で循環を見逃す。パスガードで停止は保証される）。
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
    )
    SELECT id FROM descendants WHERE id = ${newParentId} LIMIT 1
  `);
  return (result as unknown as Array<{ id: number }>).length > 0;
}

/** ノードの深さ（根 = 0）。祖先をパスガード付きで遡る。 */
async function nodeDepth(tx: Tx, userId: number, id: number): Promise<number> {
  const result = await tx.execute(sql`
    WITH RECURSIVE up AS (
      SELECT r.id, r.parent_id, 0 AS depth, ARRAY[r.id] AS path
      FROM relationships r
      WHERE r.id = ${id} AND r.user_id = ${userId}
      UNION ALL
      SELECT p.id, p.parent_id, up.depth + 1, up.path || p.id
      FROM relationships p
      JOIN up ON p.id = up.parent_id
      WHERE p.user_id = ${userId}
        AND NOT p.id = ANY(up.path)
    )
    SELECT COALESCE(max(depth), 0)::int AS depth FROM up
  `);
  return Number((result as unknown as Array<{ depth: number }>)[0]?.depth ?? 0);
}

/** ノードのサブツリーの高さ（子孫の最大深さ。子なしは 0）。 */
async function subtreeHeight(
  tx: Tx,
  userId: number,
  id: number,
): Promise<number> {
  const result = await tx.execute(sql`
    WITH RECURSIVE down AS (
      SELECT r.id, 0 AS depth, ARRAY[r.id] AS path
      FROM relationships r
      WHERE r.id = ${id} AND r.user_id = ${userId}
      UNION ALL
      SELECT c.id, down.depth + 1, down.path || c.id
      FROM relationships c
      JOIN down ON c.parent_id = down.id
      WHERE c.user_id = ${userId}
        AND NOT c.id = ANY(down.path)
    )
    SELECT COALESCE(max(depth), 0)::int AS height FROM down
  `);
  return Number(
    (result as unknown as Array<{ height: number }>)[0]?.height ?? 0,
  );
}

/**
 * 書き込み時の深さ検証（根を深さ 0 として最大 `MAX_DEPTH` 段まで）。
 *
 * 「新しい親の深さ + 1 + 自分のサブツリーの高さ」が `MAX_DEPTH - 1` を超えたら 400。
 * `PATCH` はサブツリーごと移動するので配下の高さも含める。
 * 既存 FastAPI には無い制限（無限に深い階層・重い full_path を作らせないための追加）。
 */
async function assertDepthAllowed(
  tx: Tx,
  userId: number,
  args: { nodeId?: number; newParentId: number | null },
): Promise<void> {
  const parentDepth =
    args.newParentId === null
      ? -1
      : await nodeDepth(tx, userId, args.newParentId);
  const height =
    args.nodeId === undefined
      ? 0
      : await subtreeHeight(tx, userId, args.nodeId);
  if (parentDepth + 1 + height > MAX_DEPTH - 1) {
    throw new ServiceError(400, "Maximum nesting depth exceeded");
  }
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
      // 深さ検証（親の深さ + 自分のサブツリーの高さ）。上限超過は 400。
      await assertDepthAllowed(tx, userId, { nodeId: id, newParentId });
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
