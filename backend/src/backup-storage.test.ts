import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const blobMocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), del: vi.fn() }));

vi.mock("@vercel/blob", () => blobMocks);

import { backupLocalPath, deleteBackup, downloadBackup, uploadBackup } from "./backup-storage.js";

const key = "01ARZ3NDEKTSV4RRFFQ69G5FAV.sql";
let directory = "";

afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

async function tempDirectory() {
  directory = await mkdtemp(join(tmpdir(), "cyberwatch-backup-"));
  return directory;
}

describe("backup storage", () => {
  it("validates a local backup key and rejects path traversal", () => {
    expect(backupLocalPath(key, "C:/safe/backups").endsWith(key)).toBe(true);
    expect(() => backupLocalPath("../secret.sql", "C:/safe/backups")).toThrow("BACKUP_PATH_INVALID");
  });

  it("uploads backup files only to private Blob storage", async () => {
    vi.stubEnv("BACKUP_STORAGE_DRIVER", "blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test-token");
    const dir = await tempDirectory();
    const file = join(dir, key);
    await writeFile(file, "MySQL dump fixture");

    await uploadBackup(key, file);

    expect(blobMocks.put).toHaveBeenCalledWith(`cyberwatch/backups/${key}`, expect.anything(), expect.objectContaining({ access: "private", contentType: "application/sql" }));
  });

  it("downloads and deletes private Blob backups by validated key", async () => {
    vi.stubEnv("BACKUP_STORAGE_DRIVER", "blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test-token");
    blobMocks.get.mockResolvedValue({ statusCode: 200, stream: new Response("MySQL dump fixture").body });
    const dir = await tempDirectory();
    const destination = join(dir, "restore.sql");

    await downloadBackup(key, destination);
    await deleteBackup(key, dir);

    expect(await readFile(destination, "utf8")).toBe("MySQL dump fixture");
    expect(blobMocks.get).toHaveBeenCalledWith(`cyberwatch/backups/${key}`, { access: "private", useCache: false });
    expect(blobMocks.del).toHaveBeenCalledWith(`cyberwatch/backups/${key}`);
    await expect(downloadBackup("../secret.sql", destination)).rejects.toThrow("BACKUP_PATH_INVALID");
  });

  it("keeps local backups on disk when the local driver is selected", async () => {
    const dir = await tempDirectory();
    const file = join(dir, key);
    await writeFile(file, "MySQL dump fixture");

    await uploadBackup(key, file);
    await downloadBackup(key, file);

    expect(blobMocks.put).not.toHaveBeenCalled();
    expect(blobMocks.get).not.toHaveBeenCalled();
  });
});
