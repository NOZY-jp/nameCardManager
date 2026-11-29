FROM postgres:16-alpine

# pg_bigm をソースからビルドする。
#
# LLVM の bitcode（`.bc`）はビルドしない（`with_llvm=no`）。
# - 公式イメージの PostgreSQL は LLVM_BINPATH が特定バージョン（例 /usr/lib/llvm19/bin）で
#   ビルドされており、alpine 側の clang/llvm の版が変わると bitcode のビルドが
#   `Error 127` で落ちる（2026-11-29 に CI で発生）。
# - pg_bigm は JIT の bitcode を必要としない（`.so` だけで動く）。
RUN apk add --no-cache \
    build-base \
    postgresql-dev \
    git \
    gcc \
    make

RUN git clone https://github.com/pgbigm/pg_bigm.git /tmp/pg_bigm \
    && cd /tmp/pg_bigm \
    && make USE_PGXS=1 with_llvm=no \
    && make USE_PGXS=1 with_llvm=no install \
    && rm -rf /tmp/pg_bigm

RUN apk del build-base git gcc make
