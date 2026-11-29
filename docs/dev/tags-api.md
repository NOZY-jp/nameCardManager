# タグ API（Phase 5）

FastAPI と並行稼働する Next.js 側の Route Handlers。認可は `src/lib/auth/guard.ts` を通し、
未認証は 401 `{"detail":"Not authenticated"}`。実装は `src/lib/tags/service.ts`、
入力検証は `src/lib/tags/validation.ts`。

## エンドポイント（既存 FastAPI と同一のパス・ステータス）

| メソッド | パス | 内容 | ステータス |
| --- | --- | --- | --- |
| GET | `/api/v1/tags` | 一覧（**配列**・ページネーションなし） | 200 |
| POST | `/api/v1/tags` | 作成（`{name}`） | 201 |
| GET | `/api/v1/tags/{id}` | 詳細 | 200 / 404 |
| PATCH | `/api/v1/tags/{id}` | 改名（`{name}`） | 200 / 404 / 409 / 422 |
| DELETE | `/api/v1/tags/{id}` | 削除（中間テーブルのみ。名刺は残す） | 204 / 404 |

レスポンスは `{"id": number, "name": string}` のみ（既存と同じ。`created_at` は返さない）。

## エラー形

| 条件 | ステータス | ボディ |
| --- | --- | --- |
| 未認証 | 401 | `{"detail":"Not authenticated"}` |
| 他ユーザー・存在しない ID | 404 | `{"detail":"Tag not found"}` |
| 同一ユーザー内の同名タグ | 409 | `{"detail":"Tag already exists"}` |
| 空白のみの名前 | 422 | `{"detail":"Tag name must not be empty"}`（**文字列**） |
| `name` 欠落・型違い | 422 | `{"detail":[{type,loc,msg},…]}`（配列。`type` は Zod 由来） |

- 名前は**前後の空白を削らない**（既存と同じ。`"  "` は 422、`" タグ "` はそのまま保存）。
- 一覧の順序は既存の暗黙順に合わせて id 昇順（決定的にするため明示）。
- 削除は `name_card_tags` を先に消してからタグを消す（既存 SQLAlchemy と同じ結果）。

## 検証

```bash
cd frontend
pnpm exec tsc --noEmit
pnpm exec vitest --run
pnpm build

# E2E（隔離 PostgreSQL + AUTH_SECRET + SECRET_KEY）
DATABASE_URL=... AUTH_SECRET=dummy SECRET_KEY=dummy \
  pnpm exec playwright test e2e/tags-api.spec.ts
```
