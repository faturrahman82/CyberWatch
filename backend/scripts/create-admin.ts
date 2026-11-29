import "dotenv/config";
import { ulid } from "ulid";
import argon2 from "argon2";
import { prisma } from "../src/db.js";

const name = process.env.CYBERWATCH_ADMIN_NAME?.trim();
const email = process.env.CYBERWATCH_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.CYBERWATCH_ADMIN_PASSWORD;

if (!name || !email || !password || password.length < 12) {
  console.error("Set CYBERWATCH_ADMIN_NAME, CYBERWATCH_ADMIN_EMAIL, dan CYBERWATCH_ADMIN_PASSWORD (minimal 12 karakter) pada sesi terminal ini.");
  process.exitCode = 2;
} else {
  try {
    const role = await prisma.role.findUnique({ where: { key: "ADM" } });
    if (!role) throw new Error("Jalankan npm run db:seed terlebih dahulu.");
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new Error("Email sudah terdaftar; setup admin tidak mengubah akun yang ada.");
    const user = await prisma.user.create({ data: { publicId: ulid(), name, email, passwordHash: await argon2.hash(password), roleId: role.id } });
    await prisma.auditLog.create({ data: { actorType: "system", action: "admin.initialized", targetType: "user", targetId: user.publicId, result: "success", correlationId: ulid() } });
    console.info(`Admin lab dibuat: ${user.email}`);
  } catch (error) {
    console.error("Setup admin gagal:", error instanceof Error ? error.message : "unknown error");
    process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
}
