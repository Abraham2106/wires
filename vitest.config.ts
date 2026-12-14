import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    passWithNoTests: true,
    fileParallelism: false,
    maxWorkers: 1,
    include: [
      "packages/**/tests/**/*.test.ts",
      "apps/**/tests/**/*.test.ts",
      "rpa/**/*.test.mjs",
    ],
  },
});
