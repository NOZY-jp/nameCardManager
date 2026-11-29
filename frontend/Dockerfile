FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# バージョンを固定しないと corepack が最新の pnpm (12 系) を取り、
# build script 承認仕様の変更で pnpm install が ERR_PNPM_IGNORED_BUILDS で落ちる。
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate

FROM base AS deps
WORKDIR /app
# pnpm-workspace.yaml の allowBuilds（sharp / esbuild などの build script 許可）も必要
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM base AS dev
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
CMD ["pnpm", "dev"]

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}

RUN pnpm build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

ENV NEXT_PUBLIC_API_BASE_URL=/api/v1
# Next.js の standalone サーバーは `process.env.HOSTNAME` を bind アドレスに使う。
# Docker は実行時に HOSTNAME をコンテナ ID（=コンテナ IP に解決される）で注入するため、
# 未設定のままだと eth0 にだけ bind し、healthcheck の 127.0.0.1:3000 が ECONNREFUSED
# になってコンテナが unhealthy になる。0.0.0.0 に固定する（compose 側でも明示）。
ENV HOSTNAME=0.0.0.0
# 本番は alpine（musl）。sharp は linuxmusl-x64 のネイティブ実装 + libvips を使う。
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# sharp のネイティブ部分（libvips の共有ライブラリ）は Next.js の standalone トレースに
# 含まれない（`.node` だけがコピーされ、dlopen 時に libvips-cpp.so が見つからず 500 になる）。
# build 段の実物を pnpm のレイアウト（.pnpm/<pkg>/node_modules/@img/... の相対リンク）ごと
# 入れ替えて、実行時と同じ解決経路でロードできるようにする。
# musl 以外（glibc 版など）は runner に残さない（イメージ肥大と取り違えの防止）。
RUN --mount=from=builder,source=/app/node_modules/.pnpm,target=/build/pnpm \
    set -eux; \
    rm -rf node_modules/.pnpm/@img+sharp-* node_modules/.pnpm/sharp@*; \
    cp -a /build/pnpm/@img+sharp-* /build/pnpm/sharp@* node_modules/.pnpm/; \
    for d in node_modules/.pnpm/@img+sharp-*; do \
      case "$d" in \
        *linuxmusl-*) : ;; \
        *) rm -rf "$d" ;; \
      esac; \
    done; \
    node -e "require('sharp')"; \
    node -e "require('sharp')({create:{width:8,height:8,channels:3,background:'#fff'}}).webp().toBuffer().then((b)=>{if(!b||!b.length)throw new Error('webp encode failed');console.log('sharp smoke ok:',b.length,'bytes')})"

EXPOSE 3000
CMD ["node", "server.js"]
