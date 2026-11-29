import { describe, expect, it } from "vitest";
import { stagingPreflightFailures } from "../scripts/staging-preflight.js";

const validEnvironment: Record<string, string> = {
  NODE_ENV: "production",
  STAGING_BASE_URL: "https://cyberwatch-stage.example",
  STAGING_API_URL: "https://api.cyberwatch-stage.example",
  FRONTEND_ORIGIN: "https://cyberwatch-stage.example",
  SESSION_SECURE: "true",
  SESSION_SECRET: "A9kLm2PqR5tUv8WxY1zBc4De7FgHi0JkNo3pQr6StUv9Xy2Za5Bc8De1Fg4",
  DATABASE_URL: "mysql://stage_user:stage_password@mysql.example:3306/cyberwatch_staging",
  DATABASE_SSL_CA_BASE64: Buffer.from("-----BEGIN CERTIFICATE-----\nlocal-test-ca\n-----END CERTIFICATE-----").toString("base64"),
  STAGING_DATABASE_NAME: "cyberwatch_staging",
  HMON_API_KEY: "local-test-hmps-key",
  HMON_BASE_URL: "https://monitoring.example.com/api/monitor/v1",
  HMON_ALLOWED_HOSTS: "monitoring.example.com",
  PROXMOX_API_TOKEN: "monitor@pam!read-only=local-test-token",
  PROXMOX_BASE_URL: "https://proxmox.example.com",
  PROXMOX_ALLOWED_HOSTS: "proxmox.example.com",
};

describe("staging preflight", () => {
  it("accepts an isolated HTTPS staging configuration without printing secrets", () => {
    expect(stagingPreflightFailures(validEnvironment)).toEqual([]);
  });

  it("rejects insecure origins, weak sessions, and a reserved local database", () => {
    const failures = stagingPreflightFailures({
      ...validEnvironment,
      STAGING_BASE_URL: "http://localhost:5173",
      FRONTEND_ORIGIN: "http://localhost:5173",
      SESSION_SECURE: "false",
      SESSION_SECRET: "change-me",
      DATABASE_URL: "mysql://user:pass@127.0.0.1:3306/bgcw_lab",
      STAGING_DATABASE_NAME: "bgcw_lab",
    });

    expect(failures).toEqual(expect.arrayContaining([
      expect.stringContaining("STAGING_BASE_URL"),
      expect.stringContaining("SESSION_SECURE"),
      expect.stringContaining("SESSION_SECRET"),
      expect.stringContaining("database bgcw lab/test lokal"),
    ]));
  });

  it("requires both monitoring secrets and rejects a wrong Proxmox host", () => {
    const failures = stagingPreflightFailures({
      ...validEnvironment,
      HMON_API_KEY: "",
      PROXMOX_API_TOKEN: "PVEAPIToken=already-prefixed",
      PROXMOX_BASE_URL: "https://unapproved.example",
    });

    expect(failures).toEqual(expect.arrayContaining([
      expect.stringContaining("HMON_API_KEY"),
      expect.stringContaining("PROXMOX_API_TOKEN"),
      expect.stringContaining("PROXMOX_BASE_URL"),
    ]));
    expect(failures.join(" ")).not.toContain(validEnvironment.HMON_API_KEY);
    expect(failures.join(" ")).not.toContain(validEnvironment.PROXMOX_API_TOKEN);
  });

  it("requires a base64 PEM CA bundle for the remote database", () => {
    const failures = stagingPreflightFailures({ ...validEnvironment, DATABASE_SSL_CA_BASE64: "" });
    expect(failures).toEqual(expect.arrayContaining([expect.stringContaining("DATABASE_SSL_CA_BASE64")]));
  });
});
