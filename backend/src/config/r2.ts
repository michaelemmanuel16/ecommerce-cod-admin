import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import path from 'path';

// Cloudflare R2 (S3-compatible) object storage for uploaded images.
// When the R2_* env vars are absent (e.g. local dev, CI), the upload
// controller falls back to local disk storage instead.

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const bucket = process.env.R2_BUCKET;
// Public base URL that serves the bucket (e.g. https://img.codadminpro.com).
const publicUrl = process.env.R2_PUBLIC_URL;

/**
 * Host of the public image storage (from R2_PUBLIC_URL), or null when storage is not configured. The checkout
 * product banner must be on this host (F-418). Read from the environment on each call so a test can set it.
 */
export const storageHost = (): string | null => {
  const base = process.env.R2_PUBLIC_URL;
  if (!base) return null;
  try {
    return new URL(base).host.toLowerCase();
  } catch {
    return null;
  }
};

/** True when `value` is an https address on our image storage host. False while storage is not configured. */
export const isStorageUrl = (value: unknown): boolean => {
  const host = storageHost();
  if (!host || typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host.toLowerCase() === host;
  } catch {
    return false;
  }
};

export const isR2Configured = (): boolean =>
  Boolean(accountId && accessKeyId && secretAccessKey && bucket && publicUrl);

const client = isR2Configured()
  ? new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    })
  : null;

// Sanitize a filename into a safe slug (no spaces or special characters).
export const sanitizeFilename = (filename: string): string => {
  const ext = path.extname(filename);
  const nameWithoutExt = path.basename(filename, ext);
  return nameWithoutExt
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
};

/** Folders an upload can ask for besides product images (field `kind` of POST /api/upload). */
export const UPLOAD_KINDS = ['proofs', 'deposits', 'receipts'] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];
export const uploadKindOf = (value: unknown): UploadKind | undefined =>
  UPLOAD_KINDS.find((k) => k === value);

// Build a unique, tenant-scoped object key: <folder>/<tenant>/<name>-<suffix>.<ext> (folder is products unless a kind is given)
export const buildImageKey = (originalName: string, tenantId?: string | null, kind?: UploadKind): string => {
  const ext = path.extname(originalName);
  const suffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const name = sanitizeFilename(originalName) || 'image';
  const folder = kind ?? 'products';
  const prefix = tenantId ? `${folder}/${tenantId}` : `${folder}/shared`;
  return `${prefix}/${name}-${suffix}${ext}`;
};

// Upload a buffer to R2 and return its public URL.
export const uploadToR2 = async (
  buffer: Buffer,
  key: string,
  contentType: string
): Promise<string> => {
  if (!client) {
    throw new Error('R2 is not configured');
  }
  await client.send(
    new PutObjectCommand({
      Bucket: bucket!,
      Key: key,
      Body: buffer,
      ContentType: contentType,
    })
  );
  return `${publicUrl!.replace(/\/$/, '')}/${key}`;
};
