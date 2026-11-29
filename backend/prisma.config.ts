import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  datasource: {
    url: process.env.DATABASE_URL ?? "mysql://build:build@127.0.0.1:3306/build",
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL ?? "mysql://build:build@127.0.0.1:3306/build_shadow",
  },
});
