# 所属（組織階層）API（Phase 5）

FastAPI と並行稼働する Next.js 側の Route Handlers。認可は `src/lib/auth/guard.ts`。
実装は `src/lib/relationships/service.ts`、full_path の計算は `src/lib/relationships/paths.ts`。

## エンドポイント（既存 FastAPI と同一のパス・ステータス）

| メソッド | パス | 内容 | ステータス |
| --- | --- | --- | --- |
| GET | `/api/v1/relationships` | **ルートノードのみ**（配列・id 昇順） | 200 |
| GET | `/api/v1/relationships/tree` | ネストしたツリー（**再帰 CTE**） | 200 |
| POST | `/api/v1/relationships` | 作成（`{name, parent_id?}`） | 201 / 400 / 422 |
| GET | `/api/v1/relationships/{id}` | 詳細 | 200 / 404 |
| PATCH | `/api/v1/relationships/{id}` | 部分更新（`name` / `parent_id`） | 200 / 400 / 404 |
| DELETE | `/api/v1/relationships/{id}` | リーフ削除 | 204 / 400 / 404 |

レスポンス（1 ノード）:

```json
{
  "id": 1,
  "name": "営業部",
  "parent_id": 2,
  "full_path": "ダミー商事/営業部",
  "created_at": "2026-11-29T13:15:38.076000+00:00",
  "updated_at": "2026-11-29T13:15:38.076000+00:00"
}
```

ツリーの各ノードは上記に `"children": [...]` を加えた形（既存 `RelationshipTreeResponse` と同じ）。

## 既存の挙動をそのまま引き継ぐ点

- **`created_at` / `updated_at` は毎回リクエスト時刻**。`relationships` テーブルに時刻列が無く、
  既存 FastAPI も `datetime.now(UTC)` を返している。形式は FastAPI の `isoformat()` と同じ
  `+00:00`・マイクロ秒 6 桁（`src/lib/time.ts` の `isoNow()`）。
- **子ノードを持つノードの削除は 400**。子の有無は既存と同じく**ユーザーで絞らず**に判定する。
- **`PATCH` の `name` は空文字も許可**（既存は検証しない）。`POST` の空・空白のみは 422。

## ツリー（再帰 CTE）

`GET /tree` は 1 クエリで親子を取得する。

```sql
WITH RECURSIVE tree AS (
  SELECT r.id, r.parent_id, r.name, 0 AS depth,
         ARRAY[r.id] AS id_path, ARRAY[r.name]::text[] AS name_path
  FROM relationships r
  WHERE r.user_id = $1
    AND (r.parent_id IS NULL
         OR NOT EXISTS (SELECT 1 FROM relationships p
                        WHERE p.id = r.parent_id AND p.user_id = $1))
  UNION ALL
  SELECT c.id, c.parent_id, c.name, t.depth + 1,
         t.id_path || c.id, t.name_path || c.name::text
  FROM relationships c JOIN tree t ON c.parent_id = t.id
  WHERE c.user_id = $1
    AND NOT c.id = ANY(t.id_path)      -- 循環が混入しても止まる（深さでは打ち切らない）
)
SELECT id, parent_id, name, name_path FROM tree ORDER BY id_path
```

- アンカーは「親が NULL」または「親が同一ユーザーに無い」ノード（既存 `_build_tree` の
  ルート判定と同じ）。兄弟は id 昇順（`ORDER BY id_path`）。
- `full_path` は `name_path` を `/` で連結して作る（祖先を N+1 で辿らない）。
- 循環参照の検出（`PATCH`）も再帰 CTE（`descendants`）で行う。

## 深さの上限（書き込み時検証）

- **操作 API だけ**に上限がある（最大 **100 段**、根を深さ 1 とする）。超える書き込みは 400 `{"detail":"Maximum nesting depth exceeded"}`。
  - `POST`: 「親の深さ + 1」が上限を超えると 400。
  - `PATCH`: 「新しい親の深さ + 1 + **自分のサブツリーの高さ**」で判定（サブツリーごと移動するため）。
- **既存 FastAPI には無い制限**（追加した差分）。深さは再帰 CTE で実測する（`nodeDepth` / `subtreeHeight`）。
- **`import` は上限なしで受け入れる**（旧 FastAPI 互換。往復互換を壊さない）。そのため 100 段を超える
  データが入ることがある。その場合も:
  - `GET /relationships/tree` と `GET /export/json` は**全件返す**（データを表示から消さない）
  - そのデータへの **深さを増やす `PATCH` は 400**、**深さを減らす `PATCH`（根へ戻すなど）は 200**
  - つまり既存データは壊さず、操作だけ制限する
- 循環判定（`isDescendant`）も `tree` の CTE も、**深さでは打ち切らない**。打ち切ると深い階層で循環を
  見逃す（QA が 102 ノードで再現）・深いデータが表示から消える。停止はパス配列（`NOT id = ANY(path)`）で保証する。

## 並行更新（循環の防止）

`PATCH` は **1 トランザクション**で「アドバイザリロック → 子孫判定 → 更新」を行う。

- 先頭で `SELECT pg_advisory_xact_lock(980411, $user_id::int)` を取り、**同一ユーザーの所属更新を直列化**する
  （トランザクション終了で自動解放。DDL・テーブルロック不要）。
- これが無いと「A.parent=B」と「B.parent=A」を**同時に** PATCH したとき、両方が
  「相手は子孫でない」と判定して **A↔B の循環**を作れる（実際に再現した）。
- 子孫判定の CTE も `ARRAY[id]` のパスで再訪を防ぐ（**深さでは打ち切らない**。循環データが混入しても停止する）。
- テスト: `e2e/relationships-api.spec.ts` の「並行 PATCH でも循環を作れない」「50段の階層…」。

## エラー形

| 条件 | ステータス | ボディ |
| --- | --- | --- |
| 未認証 | 401 | `{"detail":"Not authenticated"}` |
| 存在しない・他ユーザーの ID | 404 | `{"detail":"Relationship not found"}` |
| 自分自身を親にする / 子孫を親にする | 400 | `{"detail":"Circular reference detected"}` |
| 存在しない・他ユーザーの `parent_id` | 400 | `{"detail":"Invalid parent_id"}` |
| 子を持つノードの削除 | 400 | `{"detail":"Cannot delete node with children"}` |
| `name` 欠落・型違い | 422 | `{"detail":[{type,loc,msg},…]}`（配列） |
| 空白のみの名前（POST） | 422 | `{"detail":"Name must not be empty"}`（文字列） |

## 検証

```bash
cd frontend
pnpm exec tsc --noEmit
pnpm exec vitest --run
pnpm build

# E2E（隔離 PostgreSQL + AUTH_SECRET + SECRET_KEY）
DATABASE_URL=... AUTH_SECRET=dummy SECRET_KEY=dummy \
  pnpm exec playwright test e2e/relationships-api.spec.ts
```
