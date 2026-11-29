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
  namecards: Array<{
    id: number;
    memo: string | null;
    relationship_ids: number[];
    tag_ids: number[];
  }>;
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

  test("同名・同一 full_path の所属でも、件数と関連の対応が保存される", async ({
    request,
  }) => {
    await signup(request);
    // 同名のルートを2つ作ると full_path が同じ行が2件できる（ID だけが違う）
    const rel1 = await (
      await request.post("/api/v1/relationships", {
        data: { name: "同名部署" },
      })
    ).json();
    const rel2 = await (
      await request.post("/api/v1/relationships", {
        data: { name: "同名部署" },
      })
    ).json();
    expect(rel1.id).not.toBe(rel2.id);
    expect(rel1.full_path).toBe(rel2.full_path);

    // 同姓同名の名刺を2枚作り、それぞれ別の所属に紐づける
    for (const relId of [rel1.id, rel2.id]) {
      const created = await request.post("/api/v1/namecards", {
        data: {
          last_name: "同名",
          first_name: "太郎",
          relationship_ids: [relId],
        },
      });
      expect(created.status()).toBe(201);
      expect((await created.json()).relationships[0].id).toBe(relId);
    }

    const before = await exportJson(request);
    expect(before.relationships).toHaveLength(2);
    expect(before.namecards).toHaveLength(2);
    const beforeLinks = before.namecards.map(
      (card) => card.relationship_ids[0],
    );
    expect(new Set(beforeLinks).size).toBe(2);

    await wipe(request, before);
    const imported = await request.post("/api/v1/import/json", {
      data: before,
    });
    expect(imported.status()).toBe(200);

    const after = await exportJson(request);
    // 件数（2件）と full_path の重複が保たれる
    expect(after.relationships).toHaveLength(2);
    expect(new Set(after.relationships.map((rel) => rel.full_path)).size).toBe(
      1,
    );
    // 関連は「別々の所属に 1:1」のまま（ID ではなく対応が保存されている）
    const afterLinks = after.namecards.map((card) => card.relationship_ids[0]);
    expect(afterLinks).toHaveLength(2);
    expect(new Set(afterLinks).size).toBe(2);
    expect(diffExports(before, after)).toEqual([]);
  });

  test("101段のJSONは import でき、tree/export に全件出る（深さを増やす PATCH は 400）", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    await signup(request);

    // 101段の所属を JSON で取り込む（import は深さ上限をかけない = 旧 FastAPI 互換）
    const relationships = Array.from({ length: 101 }, (_, index) => ({
      id: 700_001 + index,
      name: `深さ${index}`,
      parent_id: index === 0 ? null : 700_001 + index - 1,
    }));
    const imported = await request.post("/api/v1/import/json", {
      data: { version: "1.0", relationships, tags: [], namecards: [] },
    });
    expect(imported.status()).toBe(200);
    expect((await imported.json()).imported.relationships).toBe(101);

    // export に 101 件すべて入り、末端の full_path は 101 要素
    const exported = await exportJson(request);
    expect(exported.relationships).toHaveLength(101);
    const idByName = new Map(
      (
        exported.relationships as unknown as Array<{
          id: number;
          name: string;
          full_path: string;
        }>
      ).map((rel) => [rel.name, rel]),
    );
    const deepest = idByName.get("深さ100");
    expect(deepest?.full_path.split("/")).toHaveLength(101);

    // tree も 101 段すべて返す（切り捨てない）
    type TreeNode = { name: string; children: TreeNode[] };
    const tree = (await (
      await request.get("/api/v1/relationships/tree")
    ).json()) as TreeNode[];
    let node: TreeNode | undefined = tree.find(
      (entry) => entry.name === "深さ0",
    );
    let depthCount = 0;
    while (node) {
      depthCount += 1;
      node = node.children[0];
    }
    expect(depthCount).toBe(101);

    // 深さを増やす移動（無関係な根を最深の下へ）は 400
    const extra = await (
      await request.post("/api/v1/relationships", {
        data: { name: "追加の根" },
      })
    ).json();
    const deeper = await request.patch(`/api/v1/relationships/${extra.id}`, {
      data: { parent_id: deepest?.id },
    });
    expect(deeper.status()).toBe(400);
    expect(await deeper.json()).toEqual({
      detail: "Maximum nesting depth exceeded",
    });

    // 深さを減らす移動（2段目を根へ）は成功する＝既存データを救える
    const second = idByName.get("深さ1");
    const rescued = await request.patch(`/api/v1/relationships/${second?.id}`, {
      data: { parent_id: null },
    });
    expect(rescued.status()).toBe(200);
    expect((await rescued.json()).parent_id).toBeNull();
  });

  test("1,000件・10,000件の名刺で import / export の処理時間とサイズを計測", async ({
    request,
  }) => {
    test.setTimeout(600_000);
    const tag = await (
      await request.post("/api/v1/tags", { data: { name: "計測タグ" } })
    ).json();
    const rel = await (
      await request.post("/api/v1/relationships", {
        data: { name: "計測部署" },
      })
    ).json();

    const measure = async (count: number, idBase: number) => {
      // 計測ごとに別ユーザーにして、export がちょうど count 件になるようにする
      await signup(request, `e2e-perf-${count}`);
      const payload = {
        version: "1.0",
        relationships: [{ id: rel.id, name: "計測部署", parent_id: null }],
        tags: [{ id: tag.id, name: "計測タグ" }],
        namecards: Array.from({ length: count }, (_, index) => ({
          // 既存行の ID と衝突すると「既存 ID はスキップ」で取り込まれないため、
          // 実データと重ならない範囲の ID を使ってインポート量そのものを測る。
          id: idBase + index,
          last_name: `計測${index}`,
          first_name: "太郎",
          company_name: "ダミー商事",
          memo: "計測用のダミー",
          images: [
            {
              id: idBase + index,
              image_path: `dummy/perf-${index}.webp`,
              position: 0,
            },
          ],
          contact_methods: [
            {
              type: "email",
              value: `perf-${idBase + index}@example.test`,
              is_primary: true,
            },
          ],
          relationship_ids: [rel.id],
          tag_ids: [tag.id],
        })),
      };
      const payloadBytes = Buffer.byteLength(JSON.stringify(payload));

      const importStart = Date.now();
      const imported = await request.post("/api/v1/import/json", {
        data: payload,
      });
      const importMs = Date.now() - importStart;
      expect(imported.status()).toBe(200);
      expect((await imported.json()).imported.namecards).toBe(count);

      const exportStart = Date.now();
      const exported = await request.get("/api/v1/export/json");
      const exportMs = Date.now() - exportStart;
      expect(exported.status()).toBe(200);
      const exportedBytes = Buffer.byteLength(await exported.text());
      expect(((await exported.json()) as ExportPayload).namecards.length).toBe(
        count,
      );

      console.log(
        `[perf] n=${count} import ${importMs}ms (${payloadBytes} bytes) / export ${exportMs}ms (${exportedBytes} bytes)`,
      );
      // タイムアウト懸念の判定（nginx/proxy の既定 60s に対して十分小さいこと）
      expect(importMs).toBeLessThan(120_000);
      expect(exportMs).toBeLessThan(30_000);
    };

    await measure(1_000, 900_000);
    await measure(10_000, 800_000);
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
