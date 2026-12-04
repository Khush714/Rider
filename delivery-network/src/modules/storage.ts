import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { get, put } from "@vercel/blob";
import { E } from "@/lib/http";
import { sha256 } from "@/lib/crypto";

/**
 * Private object storage. Files are never served from a public path: they are only reachable through
 * authorised API handlers. Local development uses the filesystem; Vercel uses a private Blob store.
 */
const MAX_BYTES = 6 * 1024 * 1024;

function sniff(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length > 12 && buf.subarray(0, 4).toString() === "%PDF") return { mime: "application/pdf", ext: "pdf" };
  if (buf.length > 12 && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

function root() {
  return path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || ".private-storage");
}

function shouldUseBlobStorage() {
  return process.env.VERCEL === "1" || !!process.env.BLOB_STORE_ID || !!process.env.BLOB_READ_WRITE_TOKEN;
}

function requireBlobCredentials() {
  if (!process.env.BLOB_READ_WRITE_TOKEN && !(process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN)) {
    throw E.unavailable("FILE_STORAGE_NOT_CONFIGURED", "Connect a private Vercel Blob store before uploading rider documents");
  }
}

export async function putPrivateFile(buf: Buffer, opts: { allowPdf: boolean }) {
  if (buf.length === 0) throw E.badRequest("Empty file");
  if (buf.length > MAX_BYTES) throw new (await import("@/lib/http")).ApiError(413, "FILE_TOO_LARGE", "File exceeds 6 MB");
  const t = sniff(buf);
  if (!t || (t.mime === "application/pdf" && !opts.allowPdf)) throw E.unprocessable("UNSUPPORTED_FILE", "Only JPEG, PNG or WebP images (and PDF for documents) are accepted");
  const key = `${new Date().getUTCFullYear()}/${crypto.randomUUID()}.${t.ext}`;
  if (shouldUseBlobStorage()) {
    requireBlobCredentials();
    await put(key, buf, { access: "private", contentType: t.mime });
    return { key, mime: t.mime, size: buf.length, sha256: sha256(buf.toString("base64")) };
  }
  const full = path.join(root(), key);
  await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  await fs.writeFile(full, buf, { mode: 0o600 });
  return { key, mime: t.mime, size: buf.length, sha256: sha256(buf.toString("base64")) };
}

export async function getPrivateFile(key: string): Promise<Buffer> {
  if (!/^\d{4}\/[0-9a-f-]{36}\.(jpg|png|pdf|webp)$/.test(key)) throw E.notFound();
  if (shouldUseBlobStorage()) {
    requireBlobCredentials();
    const blob = await get(key, { access: "private" });
    if (!blob || blob.statusCode !== 200 || !blob.stream) throw E.notFound("File missing from storage");
    return Buffer.from(await new Response(blob.stream).arrayBuffer());
  }
  try {
    return await fs.readFile(path.join(root(), key));
  } catch {
    throw E.notFound("File missing from storage");
  }
}
