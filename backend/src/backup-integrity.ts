import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";

export async function verifyBackupFile(file: string, expectedBytes: number, expectedSha256: string) {
  const details = await stat(file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);

  const handle = await open(file, "r");
  let dumpHeader = false;
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const firstBytes = buffer.subarray(0, bytesRead).toString("utf8");
    dumpHeader = firstBytes.includes("MySQL dump") || firstBytes.includes("MariaDB dump");
  } finally {
    await handle.close();
  }

  if (details.size !== expectedBytes || hash.digest("hex") !== expectedSha256 || !dumpHeader) {
    throw new Error("BACKUP_CHECKSUM_FAILED");
  }

  return { bytes: details.size, sha256: expectedSha256 };
}
