# JSON エクスポート / インポート API（Phase 5）

FastAPI と並行稼働する Next.js 側の Route Handlers。認可は `src/lib/auth/guard.ts`。
実装は `src/lib/transfer/export.ts` / `src/lib/transfer/import.ts`、
往復比較用の正規化は `src/lib/transfer/normalize.ts`。

## エンドポイント

| メソッド | パス | 内容 | ステータス |
| --- | --- | --- | --- |
| GET | `/api/v1/export/json` | 全件 JSON エクスポート | 200 / 401 |
| POST | `/api/v1/import/json` | JSON インポート | 200 / 400 / 401 |

## エクスポートの形（既存 FastAPI と同じキー構成）

```json
{
  "exported_at": "2026-11-29T13:15:38.076000+00:00",
  "version": "1.0",
  "relationships": [{ "id", "name", "parent_id", "full_path", "created_at", "updated_at" }],
  "tags": [{ "id", "name", "created_at", "updated_at" }],
  "namecards": [
    {
      "id", "user_id", "first_name", "last_name", "first_name_kana", "last_name_kana",
      "company_name", "department", "position",
      "images": [{ "id", "image_path", "position", "created_at" }],
      "met_notes", "memo",
      "contact_methods": [{ "id", "type", "value", "is_primary" }],
      "relationships": [{ "id", "name", "parent_id", "full_path", "created_at", "updated_at" }],
      "tags": [{ "id", "name", "created_at", "updated_at" }],
      "relationship_ids": [], "tag_ids": [],
      "created_at", "updated_at"
    }
  ]
}
```

- `relationships` は **parent_id 昇順（NULL 先頭）→ id**、`tags` / `namecards` は id 昇順。
- `company_name` / `department` / `position` は**二重管理のまま**出力する（正規化しない。§Issue #8 の決定）。
- 既存と同じく、`relationships` / `tags` の `created_at`・`updated_at` は**リクエスト時刻**、
  名刺に紐づく `relationships` / `tags` の時刻は**その名刺の時刻**。形式は `+00:00`・マイクロ秒 6 桁。

## インポートの意味論（既存と同じ）

- ボディは JSON **オブジェクト**のみ。配列・空・壊れた JSON は 400 `{"detail":"Invalid JSON format"}`。
- `relationships` / `tags` / `namecards` は **ID が既に DB にあればスキップ**（既存と同じく
  ユーザーで絞らない）。そのため**同じ DB に再インポートすると全件スキップ**される。
- `tags` は**同一ユーザー内の同名タグ**があればスキップ。
- `parent_id` / `relationship_ids` / `tag_ids` は、インポート中に採番した ID へ読み替える。
  読み替え先が無い関連は無視する（既存と同じ）。
- レスポンスは `{"imported":{"relationships","tags","namecards"},"skipped":{…}}`。

## 失敗時の扱い（既存との差）

| 項目 | 既存 FastAPI | 新実装 |
| --- | --- | --- |
| 単位 | 1 リクエスト = 1 コミット（末尾のみ） | **1 リクエスト = 1 トランザクション**（同じ） |
| 途中で失敗 | 例外 → 500（DB 例外は全ロールバック） | **400** ＋ 理由（`Invalid JSON format: namecards[0].contact_methods[0]` など）。全ロールバック |
| 要素の型不正 | `KeyError` で 500 | 400（上記） |

つまり**部分適用はしない**（全件ロールバック）。既存との差は「500 ではなく 400 で理由を返す」点だけ。

## 往復互換の検証（差分ゼロ）

`e2e/export-import-api.spec.ts` が実 DB（PostgreSQL 16 + pg_bigm）で検証する。

1. **既存 FastAPI の export JSON を取り込む**: `e2e/fixtures/fastapi-export.json` は
   `backend/tools/make_export_fixture.py` が**既存 FastAPI の `export_json` をそのまま呼んで**
   生成したもの（`uv run python tools/make_export_fixture.py` で再生成できる。ダミー値のみ）。
   これを新実装の `/import/json` に投入し、新実装の `/export/json` と**正規化して一致**することを確認。
2. **新実装の往復**: export → 全削除 → import → export で**差分ゼロ**。

比較の正規化（`normalizeExport` / `diffExports`）:

- 落とす: `exported_at` / `created_at` / `updated_at`（既存は relations/tags に毎回 now() を入れ、
  テーブルに時刻列も無いため往復で一致しない）、すべての `id` と `user_id`（採番し直される）。
- 置き換える: `tag_ids` → タグ名、`relationship_ids` → `full_path`。
- 残す: 名刺のスカラー項目、画像（`image_path`・`position`）、連絡先（`type`/`value`/`is_primary`）、
  紐づくタグ名・所属 `full_path`、所属の `name`/`full_path`、タグの `name`。
- 配列は並べ替えてから比較する（順序は契約としない）。

## 検証

```bash
cd frontend
pnpm exec tsc --noEmit
pnpm exec vitest --run       # normalize の単体テスト（fixture を使う）
pnpm build

# フィクスチャの再生成（FastAPI のコードをそのまま実行）
cd ../backend && uv run python tools/make_export_fixture.py

# E2E（隔離 PostgreSQL + pg_bigm + AUTH_SECRET + SECRET_KEY）
DATABASE_URL=... AUTH_SECRET=dummy SECRET_KEY=dummy \
  pnpm exec playwright test e2e/export-import-api.spec.ts
```

CI の `api-e2e` ジョブが PostgreSQL 16 + pg_bigm のコンテナを立てて同じ E2E を実行する。
