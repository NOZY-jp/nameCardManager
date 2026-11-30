/**
 * 認証 API（login / register）のレート制限。
 *
 * - キーはクライアント IP（`X-Forwarded-For` の先頭 → `X-Real-IP` → `unknown`）。
 * - スライディングウィンドウ 2 本（1 分 / 15 分）で判定する。**成功・失敗の両方**を数える。
 * - 超過時は 429 `{"detail":"Too many requests"}` ＋ `Retry-After`（秒）。
 * - ストアは**プロセス内**（単一インスタンス前提）。`MAX_TRACKED_CLIENTS` 件を超えたら
 *   最終アクセスが古いものから追い出す（Phase 4 の uploads Map と同じ方針）。
 *   複数インスタンスに増やす場合は外部ストア（Redis 等）へ移す必要がある。
 */
import { isIP } from "node:net";
import { NextResponse } from "next/server";

/** 1 分あたりの上限（既定）。 */
export const DEFAULT_MAX_PER_MINUTE = 5;
/** 15 分あたりの上限（既定）。 */
export const DEFAULT_MAX_PER_15_MINUTES = 20;
/** 追跡するクライアント（IP）数の上限。 */
export const MAX_TRACKED_CLIENTS = 10_000;

const MINUTE_MS = 60 * 1000;
const WINDOW_MS = 15 * MINUTE_MS;
/** 追跡する IP 文字列の最大長（ヘッダの乱用対策）。 */
const MAX_IP_LENGTH = 64;

type Entry = { hits: number[]; lastSeen: number };

const globalStore = globalThis as unknown as {
  __namecardAuthRateLimit?: Map<string, Entry>;
};
if (!globalStore.__namecardAuthRateLimit) {
  globalStore.__namecardAuthRateLimit = new Map();
}
const store = globalStore.__namecardAuthRateLimit;

export type RateLimitConfig = {
  perMinute: number;
  per15Minutes: number;
};

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** 環境変数から上限を読む（毎回読むので、テストで切り替えられる）。 */
export function rateLimitConfig(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitConfig {
  return {
    perMinute: positiveInt(
      env.AUTH_RATE_LIMIT_PER_MINUTE,
      DEFAULT_MAX_PER_MINUTE,
    ),
    per15Minutes: positiveInt(
      env.AUTH_RATE_LIMIT_PER_15_MINUTES,
      DEFAULT_MAX_PER_15_MINUTES,
    ),
  };
}

/**
 * クライアント IP を決める。**信頼する経路**: client → Cloudflare → cloudflared → nginx → app。
 *
 * 1. `CF-Connecting-IP` … Cloudflare が**上書き**するため詐称できない（本番の唯一の真の送信元）。
 * 2. `X-Forwarded-For` の**末尾** … 直近のプロキシが追記した値。**先頭はクライアントが自由に
 *    設定できる**（`$proxy_add_x_forwarded_for` は既存値を残して末尾に追記する）ので使わない。
 * 3. `X-Real-IP`、最後に `unknown`。
 *
 * 前提: オリジン（app）を直接公開しないこと。nginx の `$remote_addr` は cloudflared 経由だと
 * 127.0.0.1 になるため、IP の判定は上記ヘッダに依存する。値は IPv4/IPv6 として妥当なものだけ採用し、
 * 不正・空・長すぎる値は次の候補へフォールバックする。
 */
export function resolveClientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf && isIp(cf)) return cf.slice(0, MAX_IP_LENGTH);

  const forwarded = headers.get("x-forwarded-for");
  const hops = (forwarded ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop !== "");
  const last = hops[hops.length - 1];
  if (last && isIp(last)) return last.slice(0, MAX_IP_LENGTH);

  const real = headers.get("x-real-ip")?.trim();
  if (real && isIp(real)) return real.slice(0, MAX_IP_LENGTH);

  return "unknown";
}

function isIp(value: string): boolean {
  return isIP(value) !== 0;
}

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

function evictIfNeeded(now: number): void {
  if (store.size < MAX_TRACKED_CLIENTS) return;
  // 期限切れを先に掃除し、それでも溢れるなら最終アクセスが最も古いものを落とす
  for (const [key, entry] of store) {
    if (now - entry.lastSeen > WINDOW_MS) store.delete(key);
  }
  while (store.size >= MAX_TRACKED_CLIENTS) {
    let oldestKey: string | null = null;
    let oldestSeen = Number.POSITIVE_INFINITY;
    for (const [key, entry] of store) {
      if (entry.lastSeen < oldestSeen) {
        oldestSeen = entry.lastSeen;
        oldestKey = key;
      }
    }
    if (oldestKey === null) break;
    store.delete(oldestKey);
  }
}

/**
 * 1 回分の試行を判定して記録する。
 *
 * 上限に達している場合は**記録しない**（拒否し続けて延命しないため）。
 */
export function consumeAuthAttempt(
  key: string,
  now: number = Date.now(),
  config: RateLimitConfig = rateLimitConfig(),
): RateLimitResult {
  const entry = store.get(key);
  const hits = (entry?.hits ?? []).filter((at) => now - at < WINDOW_MS);

  const withinMinute = hits.filter((at) => now - at < MINUTE_MS);
  if (withinMinute.length >= config.perMinute) {
    const oldest = withinMinute[0];
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((oldest + MINUTE_MS - now) / 1000),
      ),
    };
  }
  if (hits.length >= config.per15Minutes) {
    const oldest = hits[0];
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((oldest + WINDOW_MS - now) / 1000),
      ),
    };
  }

  hits.push(now);
  // 上限までしか保持しない（配列が伸びてメモリを食わないように）
  const capped = hits.slice(-Math.max(config.perMinute, config.per15Minutes));
  if (entry) {
    entry.hits = capped;
    entry.lastSeen = now;
  } else {
    evictIfNeeded(now);
    store.set(key, { hits: capped, lastSeen: now });
  }
  return { allowed: true };
}

/** 429 レスポンス（`Retry-After` 付き）。 */
export function tooManyRequests(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { detail: "Too many requests" },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/**
 * Route Handler 用の入口。許可なら null、超過なら 429 レスポンスを返す。
 */
export function authRateLimit(
  request: Request,
  now: number = Date.now(),
): NextResponse | null {
  const key = resolveClientIp(request.headers);
  const result = consumeAuthAttempt(key, now);
  return result.allowed ? null : tooManyRequests(result.retryAfterSeconds);
}

/** テスト用: ストアを空にする。 */
export function resetAuthRateLimit(): void {
  store.clear();
}

/** テスト用: 現在の追跡件数。 */
export function trackedClientCount(): number {
  return store.size;
}
