import { defineConfig } from "vitest/config";
// Integration tests share one database, so files run one at a time.
export default defineConfig({ test: { include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"], fileParallelism: false, testTimeout: 20_000, hookTimeout: 60_000 } });
