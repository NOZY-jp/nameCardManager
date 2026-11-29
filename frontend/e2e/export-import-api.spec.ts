/**
 * JSON エクスポート / インポート API の E2E。
 *
 * 往復互換の検証（差分ゼロ）を含む:
 * (a) 既存 FastAPI の export で作った JSON（`e2e/fixtures/fastapi-export.json`。
 *     `backend/tools/make_export_fixture.py` が既存コードで生成）を取り込み、
 *     新実装の export と正規化して一致すること。
 * (b) 新実装の export → import → export が一致すること。
 *
 * 前提: 隔離 PostgreSQL（DATABASE_URL）、AUTH_SECRET、SECRET_KEY が設定されていること。
 */

import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { diffExports } from "../src/lib/transfer/normalize";
import fixture from "./fixtures/fastapi-export.json";

const PASSWORD = "DummyPass123!";

type ExportPayload = {
  exported_at: string;
  version: string;
  relationships: Array<{ id: number; full_path: string }>;
  tags: Array<{ id: number; name: string }>;
  namecards: Array<{ id: number; memo: string | null }>;
};

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

async function signup(
  request: APIRequestContext,
  prefix = "e2e-io",
): Promise<void> {
  const email = uniqueEmail(prefix);
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);
  const login = await request.post("/api/v1/auth/login", {
    data: { email, password: PASSWORD },
  });
  expect(login.status()).toBe(200);
}

async function exportJson(request: APIRequestContext): Promise<ExportPayload> {
  const response = await request.get("/api/v1/export/json");
  expect(response.status()).toBe(200);
  return (await response.json()) as ExportPayload;
}

/** そのユーザーのデータを全消しする（往復テストの前処理）。 */
async function wipe(request: APIRequestContext, payload: ExportPayload) {
  for (const card of payload.namecards) {
    expect(
      (await request.delete(`/api/v1/namecards/${card.id}`)).status(),
    ).toBe(204);
  }
  // 子から先に消す（子を持つノードは 400 で消せない）
  const rels = [...payload.relationships].sort(
    (a, b) => b.full_path.length - a.full_path.length,
  );
  for (const rel of rels) {
    expect(
      (await request.delete(`/api/v1/relationships/${rel.id}`)).status(),
    ).toBe(204);
  }
  for (const tag of payload.tags) {
    expect((await request.delete(`/api/v1/tags/${tag.id}`)).status()).toBe(204);
  }
}

test.describe("JSON エクスポート / インポート API", () => {
  test("未認証は 401", async ({ request }) => {
    expect((await request.get("/api/v1/export/json")).status()).toBe(401);
    expect(
      (await request.post("/api/v1/import/json", { data: {} })).status(),
    ).toBe(401);
  });

  test("エクスポートは既存と同じキー構成（二重管理も保持）", async ({
    request,
  }) => {
    await signup(request);
    const tag = await (
      await request.post("/api/v1/tags", { data: { name: "ダミータグ" } })
    ).json();
    const root = await (
      await request.post("/api/v1/relationships", {
        data: { name: "ダミー商事" },
      })
    ).json();
    const cardResponse = await request.post("/api/v1/namecards", {
      data: {
        last_name: "サンプル",
        first_name: "太郎",
        company_name: "ダミー商事",
        department: "営業部",
        position: "課長",
        met_notes: "ダミー展示会",
        memo: "100%ダミー",
        image_paths: ["dummy/front.webp"],
        contact_methods: [
          { type: "email", value: "sample@example.test", is_primary: true },
        ],
        tag_ids: [tag.id],
        relationship_ids: [root.id],
      },
    });
    expect(cardResponse.status()).toBe(201);

    const payload = await exportJson(request);
    expect(payload).toHaveProperty("exported_at");
    expect(payload.version).toBe("1.0");
    expect(payload.tags).toHaveLength(1);
    expect(payload.relationships).toHaveLength(1);

    const card = payload.namecards[0] as unknown as Record<string, unknown>;
    expect(Object.keys(card).sort()).toEqual(
      [
        "company_name",
        "contact_methods",
        "created_at",
        "department",
        "first_name",
        "first_name_kana",
        "id",
        "images",
        "last_name",
        "last_name_kana",
        "memo",
        "met_notes",
        "position",
        "relationship_ids",
        "relationships",
        "tag_ids",
        "tags",
        "updated_at",
        "user_id",
      ].sort(),
    );
    expect(card.company_name).toBe("ダミー商事");
    expect(card.department).toBe("営業部");
    expect(card.position).toBe("課長");
    expect(card.tag_ids).toEqual([tag.id]);
    expect(card.relationship_ids).toEqual([root.id]);
    expect(card.relationships).toEqual([
      expect.objectContaining({ id: root.id, name: "ダミー商事" }),
    ]);
    expect(card.images).toEqual([
      expect.objectContaining({ image_path: "dummy/front.webp", position: 0 }),
    ]);
  });

  test("既存 FastAPI の export JSON を取り込んで一致する（差分ゼロ）", async ({
    request,
  }) => {
    await signup(request);
    const imported = await request.post("/api/v1/import/json", {
      data: fixture,
    });
    expect(imported.status()).toBe(200);
    const counts = await imported.json();
    expect(counts.imported.relationships).toBe(fixture.relationships.length);
    expect(counts.imported.tags).toBe(fixture.tags.length);
    expect(counts.imported.namecards).toBe(fixture.namecards.length);

    const exported = await exportJson(request);
    expect(diffExports(fixture, exported)).toEqual([]);
  });

  test("新実装の export → import → export で差分ゼロ", async ({ request }) => {
    await signup(request);
    const tag = await (
      await request.post("/api/v1/tags", { data: { name: "ダミー取引先" } })
    ).json();
    const root = await (
      await request.post("/api/v1/relationships", {
        data: { name: "ダミー商事" },
      })
    ).json();
    const child = await (
      await request.post("/api/v1/relationships", {
        data: { name: "営業部", parent_id: root.id },
      })
    ).json();
    const created = await request.post("/api/v1/namecards", {
      data: {
        last_name: "往復",
        first_name: "太郎",
        company_name: "ダミー商事",
        memo: "往復テスト",
        image_paths: ["dummy/a.webp", "dummy/b.webp"],
        contact_methods: [{ type: "tel", value: "03-0000-0009" }],
        tag_ids: [tag.id],
        relationship_ids: [child.id],
      },
    });
    expect(created.status()).toBe(201);

    const before = await exportJson(request);
    await wipe(request, before);
    expect((await exportJson(request)).namecards).toHaveLength(0);

    const imported = await request.post("/api/v1/import/json", {
      data: before,
    });
    expect(imported.status()).toBe(200);
    const counts = await imported.json();
    expect(counts.imported).toEqual({
      relationships: 2,
      tags: 1,
      namecards: 1,
    });
    expect(counts.skipped).toEqual({
      relationships: 0,
      tags: 0,
      namecards: 0,
    });

    const after = await exportJson(request);
    expect(diffExports(before, after)).toEqual([]);
  });

  test("同じ DB に再インポートすると全件スキップ（既存と同じ ID 判定）", async ({
    request,
  }) => {
    await signup(request);
    await request.post("/api/v1/tags", { data: { name: "ダミー再取込" } });
    const before = await exportJson(request);

    const again = await request.post("/api/v1/import/json", {
      data: before,
    });
    expect(again.status()).toBe(200);
    const counts = await again.json();
    expect(counts.imported).toEqual({
      relationships: 0,
      tags: 0,
      namecards: 0,
    });
    expect(counts.skipped.tags).toBe(1);
  });

  test("壊れた入力は 400、途中で失敗したら全ロールバック", async ({
    request,
  }) => {
    await signup(request);

    // 配列は受け付けない（既存と同じ detail）
    const arrayBody = await request.post("/api/v1/import/json", {
      data: [],
    });
    expect(arrayBody.status()).toBe(400);
    expect(await arrayBody.json()).toEqual({ detail: "Invalid JSON format" });

    const before = await exportJson(request);
    const broken = {
      version: "1.0",
      relationships: [{ name: "ダミー新組織" }],
      tags: [{ name: "ダミー新タグ" }],
      namecards: [
        {
          last_name: "失敗",
          first_name: "太郎",
          contact_methods: [{ type: "email" }],
        },
      ],
    };
    const failed = await request.post("/api/v1/import/json", {
      data: broken,
    });
    expect(failed.status()).toBe(400);
    expect((await failed.json()).detail).toContain("contact_methods");

    const after = await exportJson(request);
    expect(diffExports(before, after)).toEqual([]);
    expect(after.tags).toHaveLength(0);
    expect(after.relationships).toHaveLength(0);
  });
});
