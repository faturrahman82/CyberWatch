import "dotenv/config";
import { ulid } from "ulid";
import { prisma } from "../src/db.js";

async function main() {
  const roleRows = [
    ["ADM", "Administrator"], ["ANA", "Analis Keamanan"], ["OPS", "Operator Infrastruktur"], ["AUD", "Auditor"],
  ] as const;
  for (const [key, label] of roleRows) await prisma.role.upsert({ where: { key }, create: { key, label }, update: { label } });

  for (const [name, source] of [["Lab Lokal", "live"], ["Demo Ilustratif", "demo"]] as const) {
    await prisma.environment.upsert({ where: { name }, create: { publicId: ulid(), name, source, active: true }, update: { source, active: true } });
  }

  const ruleRows = [
    { key: "agent.missed_heartbeat", name: "Agent tidak mengirim heartbeat", category: "agent.missed_heartbeat", config: { stale_seconds: 90, severity: "medium" } },
    { key: "service.mysql_laragon", name: "Layanan MySQL tidak tersedia", category: "service.mysql_laragon", config: { consecutive_failures: 3, severity: "high" } },
    { key: "service.cyberwatch_api", name: "Layanan API CyberWatch tidak tersedia", category: "service.cyberwatch_api", config: { consecutive_failures: 3, severity: "high" } },
    { key: "security.login_failed", name: "Kegagalan autentikasi berulang", category: "security.login_failed", config: { threshold: 5, window_minutes: 10, severity: "high" } },
    { key: "security.http_traffic_anomaly", name: "Dugaan lonjakan trafik HTTP", category: "security.http_traffic_anomaly", config: { request_threshold: 120, error_rate_percent: 20, burst_multiplier: 2, severity: "high" } },
    { key: "security.password_spray", name: "Dugaan password spray", category: "security.password_spray", config: { threshold: 5, window_minutes: 5, severity: "high" } },
    { key: "security.firewall.denied", name: "Dugaan pemindaian firewall", category: "security.firewall.denied", config: { threshold: 12, window_minutes: 1, severity: "high" } },
    { key: "network.connection_limited", name: "Lonjakan pembatasan koneksi", category: "network.connection_limited", config: { threshold: 5, window_minutes: 1, severity: "high" } },
    { key: "security.reverse_proxy.blocked", name: "Lonjakan blokir reverse proxy", category: "security.reverse_proxy.blocked", config: { threshold: 20, window_minutes: 1, severity: "medium" } },
  ];
  for (const rule of ruleRows) {
    const saved = await prisma.detectionRule.upsert({ where: { key: rule.key }, create: { ...rule, version: 1, enabled: true }, update: { name: rule.name } });
    if (JSON.stringify(saved.config) !== JSON.stringify(rule.config)) {
      const nextVersion = saved.version + 1;
      await prisma.detectionRule.update({ where: { id: saved.id }, data: { config: rule.config, version: nextVersion } });
      await prisma.ruleVersion.create({ data: { ruleId: saved.id, version: nextVersion, config: rule.config } });
    } else {
      await prisma.ruleVersion.upsert({ where: { ruleId_version: { ruleId: saved.id, version: saved.version } }, create: { ruleId: saved.id, version: saved.version, config: rule.config }, update: {} });
    }
  }

  const settings = [
    ["timezone", "Asia/Jakarta"],
    ["retention_days", { metrics: 14, events: 30, audit: 90 }],
    ["alert_threshold_pct", 85],
  ] as const;
  for (const [key, value] of settings) await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: {} });
  console.info("Seed selesai: role, lingkungan live/demo kosong, aturan, dan pengaturan dasar.");
}

main().catch((error: unknown) => { console.error("Seed gagal.", error instanceof Error ? error.message : "unknown error"); process.exitCode = 1; }).finally(() => prisma.$disconnect());
