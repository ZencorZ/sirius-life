// Synthetic bounded backup envelope only, not a production backup utility.
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const MAGIC = Buffer.from("LIFEQA1\0");
const NONCE = 12, TAG = 16, MAX = 64 * 1024 * 1024;
const HEADER = MAGIC.length + NONCE;
async function readPrivate(path, limit) {
  if (!isAbsolute(path)) throw Error("Absolute private path required");
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fh.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() ||
        (stat.mode & 0o7777) !== 0o600 || stat.size > limit)
      throw Error("Invalid private synthetic backup file");
    const buffer = await fh.readFile();
    if (buffer.length > limit) throw Error("Synthetic backup exceeds bound");
    return buffer;
  } finally { await fh.close(); }
}

export function seal(plain, key) {
  if (key.length !== 32 || plain.length === 0 || plain.length > MAX) throw Error("Invalid synthetic backup input");
  const nonce = randomBytes(NONCE), header = Buffer.concat([MAGIC, nonce]);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  cipher.setAAD(header);
  return Buffer.concat([header, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
export function unseal(envelope, key) {
  if (key.length !== 32 || envelope.length <= HEADER + TAG || envelope.length > MAX + HEADER + TAG ||
      !envelope.subarray(0, MAGIC.length).equals(MAGIC)) throw Error("Invalid synthetic archive envelope");
  const header = envelope.subarray(0, HEADER);
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(MAGIC.length), { authTagLength: TAG });
  decipher.setAAD(header);
  decipher.setAuthTag(envelope.subarray(envelope.length - TAG));
  // No output file exists unless final() authenticates all bytes.
  return Buffer.concat([decipher.update(envelope.subarray(HEADER, envelope.length - TAG)), decipher.final()]);
}
export async function transform(mode, keyPath, inputPath, outputPath) {
  if (!["encrypt", "decrypt"].includes(mode) || !isAbsolute(outputPath) ||
      new Set([keyPath, inputPath, outputPath]).size !== 3) throw Error("Invalid synthetic backup command");
  const key = await readPrivate(keyPath, 32);
  try {
    const input = await readPrivate(inputPath, mode === "encrypt" ? MAX : MAX + HEADER + TAG);
    const output = mode === "encrypt" ? seal(input, key) : unseal(input, key);
    await writeFile(outputPath, output, { flag: "wx", mode: 0o600 });
  } finally { key.fill(0); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 6) throw Error("Invalid synthetic backup command");
    await transform(...process.argv.slice(2));
  } catch {
    console.error("Synthetic backup authentication or file validation failed");
    process.exitCode = 1;
  }
}
