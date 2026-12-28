import { defineConfig } from "drizzle-kit";

// `pnpm --filter @arena/db db:generate` writes a new migration from src/schema.ts. It needs no database.
export default defineConfig({ dialect: "postgresql", schema: "./src/schema.ts", out: "./migrations" });
