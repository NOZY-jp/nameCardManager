/**
 * 認証 API のレート制限の E2E。
 *
 * 前提: **既定の上限（1分5回 / 15分20回）で動くサーバー**に対して実行する。
 * CI では既定値のままこの spec だけを別に実行する（他の spec は上限を上げて実行）。
 * IP は `X-Forwarded-For` でテストごとにランダムに変え、リトライ時も互いに影響しないようにする。
 */

import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";

const PASSWORD = "DummyPass123!";
const DEFAULT_PER_MINUTE = 5;

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

/** テスト用のダミー IP（ランダム。X-Forwarded-For の値としてだけ使う）。 */
function dummyIpHeaders(): Record<string, string> {
  const third = Math.floor(Math.random() * 256);
  const fourth = 1 + Math.floor(Math.random() * 254);
  return { "x-forwarded-for": `198.18.${third}.${fourth}` };
}

async function register(
  request: APIRequestContext,
  headers: Record<string, string>,
  email: string,
): Promise<void> {
  const response = await request.post("/api/v1/auth/register", {
    data: { email, password: PASSWORD },
    headers,
  });
  expect(response.status()).toBe(201);
}

async function login(
  request: APIRequestContext,
  headers: Record<string, string>,
  email: string,
  password: string,
) {
  return request.post("/api/v1/auth/login", {
    data: { email, password },
    headers,
  });
}

test.describe("認証レート制限", () => {
  test("ログイン失敗が続くと 429（Retry-After つき）", async ({ request }) => {
    const signupIp = dummyIpHeaders();
    const attackerIp = dummyIpHeaders();
    const email = uniqueEmail("e2e-ratelimit");
    await register(request, signupIp, email);

    for (let i = 0; i < DEFAULT_PER_MINUTE; i += 1) {
      const response = await login(request, attackerIp, email, "WrongPass!");
      expect(response.status()).toBe(401);
    }

    const blocked = await login(request, attackerIp, email, "WrongPass!");
    expect(blocked.status()).toBe(429);
    expect(await blocked.json()).toEqual({ detail: "Too many requests" });
    const retryAfter = Number(blocked.headers()["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  test("成功も数える（成功3回＋失敗2回の次の1回は 429）", async ({
    request,
  }) => {
    const signupIp = dummyIpHeaders();
    const clientIp = dummyIpHeaders();
    const email = uniqueEmail("e2e-ratelimit-ok");
    await register(request, signupIp, email);

    for (let i = 0; i < 3; i += 1) {
      const ok = await login(request, clientIp, email, PASSWORD);
      expect(ok.status()).toBe(200);
    }
    for (let i = 0; i < DEFAULT_PER_MINUTE - 3; i += 1) {
      const ng = await login(request, clientIp, email, "WrongPass!");
      expect(ng.status()).toBe(401);
    }
    const blocked = await login(request, clientIp, email, PASSWORD);
    expect(blocked.status()).toBe(429);
  });

  test("CF-Connecting-IP が固定なら XFF を詐称しても 429 になる", async ({
    request,
  }) => {
    const signupIp = dummyIpHeaders();
    const email = uniqueEmail("e2e-ratelimit-cf");
    await register(request, signupIp, email);

    // 同じ CF-Connecting-IP で、X-Forwarded-For の先頭だけ毎回変える（詐称の想定）
    const cfIp = "192.0.2.200";
    for (let i = 0; i < DEFAULT_PER_MINUTE; i += 1) {
      const response = await login(
        request,
        {
          "cf-connecting-ip": cfIp,
          "x-forwarded-for": `10.${i}.${i}.${i}, ${cfIp}`,
        },
        email,
        "WrongPass!",
      );
      expect(response.status()).toBe(401);
    }

    const blocked = await login(
      request,
      { "cf-connecting-ip": cfIp, "x-forwarded-for": "9.9.9.9, 192.0.2.200" },
      email,
      "WrongPass!",
    );
    expect(blocked.status()).toBe(429);
    expect(await blocked.json()).toEqual({ detail: "Too many requests" });
  });

  test("別の IP は影響を受けない", async ({ request }) => {
    const signupIp = dummyIpHeaders();
    const heavyIp = dummyIpHeaders();
    const otherIp = dummyIpHeaders();
    const email = uniqueEmail("e2e-ratelimit-other");
    await register(request, signupIp, email);

    for (let i = 0; i < DEFAULT_PER_MINUTE; i += 1) {
      await login(request, heavyIp, email, "WrongPass!");
    }
    expect((await login(request, heavyIp, email, PASSWORD)).status()).toBe(429);

    // 別 IP からの同じ試行は 401（制限は IP 単位）
    expect((await login(request, otherIp, email, "WrongPass!")).status()).toBe(
      401,
    );
    expect((await login(request, otherIp, email, PASSWORD)).status()).toBe(200);
  });
});
