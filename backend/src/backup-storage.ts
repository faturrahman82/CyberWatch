import { del, get, put } from "@vercel/blob";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const backupKeyPattern = /^[0-9A-HJKMNP-TV-Z]{26}\.sql$/;
const blobPrefix = "cyberwatch/backups/";

export type BackupStorageDriver = "local" | "blob";

export function backupStorageDriver(): BackupStorageDriver {
  const driver = process.env.BACKUP_STORAGE_DRIVER ?? "local";
  if (driver !== "local" && driver !== "blob") throw new Error("BACKUP_STORAGE_DRIVER_INVALID");
  return driver;
}

export function backupLocalPath(storageKey: string | null, backupDir: string) {
  if (!storageKey || !backupKeyPattern.test(storageKey)) throw new Error("BACKUP_PATH_INVALID");
  return resolve(backupDir, storageKey);
}

function blobPath(storageKey: string) {
  if (!backupKeyPattern.test(storageKey)) throw new Error("BACKUP_PATH_INVALID");
  return `${blobPrefix}${storageKey}`;
}

function requireBlobConfiguration() {
  if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID) throw new Error("BACKUP_BLOB_NOT_CONFIGURED");
}

export async function uploadBackup(storageKey: string, source: string) {
  const localPath = backupLocalPath(storageKey, dirname(source));
  if (resolve(source) !== localPath) throw new Error("BACKUP_PATH_INVALID");
  await access(source);
  if (backupStorageDriver() === "local") return;
  requireBlobConfiguration();
  const fileSize = (await stat(source)).size;
  await put(blobPath(storageKey), createReadStream(source), {
    access: "private",
    contentType: "application/sql",
    multipart: fileSize >= 8 * 1024 * 1024,
  });
}

export async function downloadBackup(storageKey: string, destination: string) {
  if (backupStorageDriver() === "local") return;
  requireBlobConfiguration();
  const blob = await get(blobPath(storageKey), { access: "private", useCache: false });
  if (!blob || blob.statusCode !== 200) throw new Error("BACKUP_OBJECT_NOT_FOUND");
  await mkdir(dirname(destination), { recursive: true });
  await pipeline(Readable.fromWeb(blob.stream as unknown as import("node:stream/web").ReadableStream), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
}

export async function deleteBackup(storageKey: string, backupDir: string) {
  const path = backupLocalPath(storageKey, backupDir);
  if (backupStorageDriver() === "local") {
    await rm(path, { force: true });
    return;
  }
  requireBlobConfiguration();
  await del(blobPath(storageKey));
}
