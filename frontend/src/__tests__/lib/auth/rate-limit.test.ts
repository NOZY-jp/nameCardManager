import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  consumeAuthAttempt,
  MAX_TRACKED_CLIENTS,
  rateLimitConfig,
  resetAuthRateLimit,
  resolveClientIp,
  trackedClientCount,
} from "@/lib/auth/rate-limit";

const ENV_KEYS = [
  "AUTH_RATE_LIMIT_PER_MINUTE",
  "AUTH_RATE_LIMIT_PER_15_MINUTES",
] as const;

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe("認証レート制限", () => {
  beforeEach(() => {
    resetAuthRateLimit();
    clearEnv();
  });
  afterEach(clearEnv);

  it("既定は 1分5回（6回目で拒否）", () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i += 1) {
      expect(consumeAuthAttempt("1.1.1.1", now + i).allowed).toBe(true);
    }
    const blocked = consumeAuthAttempt("1.1.1.1", now + 5);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });

  it("1分の窓を過ぎれば再び許可される", () => {
    const now = 2_000_000;
    for (let i = 0; i < 5; i += 1) consumeAuthAttempt("2.2.2.2", now + i);
    expect(consumeAuthAttempt("2.2.2.2", now + 6).allowed).toBe(false);
    // 最初の試行から 60 秒を過ぎた時点で枠が空く
    expect(consumeAuthAttempt("2.2.2.2", now + 60_001).allowed).toBe(true);
  });

  it("IP ごとに独立して数える", () => {
    const now = 3_000_000;
    for (let i = 0; i < 5; i += 1) consumeAuthAttempt("3.3.3.3", now + i);
    expect(consumeAuthAttempt("3.3.3.3", now + 10).allowed).toBe(false);
    expect(consumeAuthAttempt("4.4.4.4", now + 10).allowed).toBe(true);
  });

  it("15分の上限（1分あたりには達しない間隔でも拒否される）", () => {
    const now = 4_000_000;
    // 1分上限を上げて 15 分上限だけ効かせる
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = "100";
    process.env.AUTH_RATE_LIMIT_PER_15_MINUTES = "3";
    expect(rateLimitConfig()).toEqual({ perMinute: 100, per15Minutes: 3 });
    for (let i = 0; i < 3; i += 1) {
      expect(consumeAuthAttempt("5.5.5.5", now + i * 120_000).allowed).toBe(
        true,
      );
    }
    const blocked = consumeAuthAttempt("5.5.5.5", now + 400_000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(60);
    }
  });

  it("環境変数が不正なら既定値に戻る", () => {
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = "0";
    process.env.AUTH_RATE_LIMIT_PER_15_MINUTES = "abc";
    expect(rateLimitConfig()).toEqual({ perMinute: 5, per15Minutes: 20 });
  });

  it("拒否しても記録しない（拒否で待ち時間が延びない）", () => {
    const now = 6_000_000;
    for (let i = 0; i < 5; i += 1) consumeAuthAttempt("6.6.6.6", now + i);
    const first = consumeAuthAttempt("6.6.6.6", now + 6);
    const later = consumeAuthAttempt("6.6.6.6", now + 30);
    expect(first.allowed).toBe(false);
    expect(later.allowed).toBe(false);
    if (!first.allowed && !later.allowed) {
      expect(later.retryAfterSeconds).toBeLessThanOrEqual(
        first.retryAfterSeconds,
      );
    }
  });

  it("追跡件数は上限で頭打ちになる（メモリを食いつぶさない）", () => {
    const now = 7_000_000;
    for (let i = 0; i < MAX_TRACKED_CLIENTS + 50; i += 1) {
      consumeAuthAttempt(`10.0.${Math.floor(i / 256)}.${i % 256}`, now + i);
    }
    expect(trackedClientCount()).toBeLessThanOrEqual(MAX_TRACKED_CLIENTS);
  });

  it("IP の解決は X-Forwarded-For の先頭 → X-Real-IP → unknown", () => {
    expect(
      resolveClientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })),
    ).toBe("1.2.3.4");
    expect(resolveClientIp(new Headers({ "x-real-ip": "9.9.9.9" }))).toBe(
      "9.9.9.9",
    );
    expect(resolveClientIp(new Headers())).toBe("unknown");
    expect(resolveClientIp(new Headers({ "x-forwarded-for": "   " }))).toBe(
      "unknown",
    );
    expect(
      resolveClientIp(new Headers({ "x-forwarded-for": "a".repeat(200) })),
    ).toHaveLength(64);
  });
});
