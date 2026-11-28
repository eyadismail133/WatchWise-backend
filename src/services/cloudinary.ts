import { createHash } from "node:crypto";

/**
 * Server-signed Cloudinary uploads for profile pictures. The browser uploads
 * straight to Cloudinary, but only with parameters this server signed, so the
 * API secret never leaves the backend and uploads are pinned to one folder,
 * one public ID per user, image formats and a square face crop.
 */

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export const AVATAR_FOLDER = "watchwise/avatars";

/**
 * Normalises a pasted CLOUDINARY_URL: the Cloudinary dashboard shows it as
 * `CLOUDINARY_URL=cloudinary://...`, and values are often pasted with quotes.
 */
function cleanCloudinaryUrl(raw: string): string {
  return raw
    .trim()
    .replace(/^CLOUDINARY_URL\s*=\s*/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

function parseCloudinaryUrl(raw: string): CloudinaryConfig | null {
  const match = /^cloudinary:\/\/([^:\s]+):([^@\s]+)@([^/?\s]+)\/?$/.exec(cleanCloudinaryUrl(raw));
  if (!match) return null;
  const [, apiKey, apiSecret, cloudName] = match;
  // Placeholders copied from the dashboard before revealing the real values.
  if ([apiKey, apiSecret, cloudName].some((v) => v.startsWith("<") || v.includes("*"))) return null;
  return { apiKey, apiSecret, cloudName };
}

/** Reads CLOUDINARY_URL (cloudinary://key:secret@cloud) or the three separate variables. */
export function readCloudinaryConfig(env: NodeJS.ProcessEnv = process.env): CloudinaryConfig | null {
  const url = env.CLOUDINARY_URL;
  if (url?.trim()) {
    const parsed = parseCloudinaryUrl(url);
    if (parsed) return parsed;
  }
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  if (cloudName && apiKey && apiSecret) return { cloudName, apiKey, apiSecret };
  return null;
}

/** Why the config is missing, in words that never include a secret. */
export function cloudinaryConfigProblem(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.CLOUDINARY_URL;
  if (url?.trim()) {
    return "CLOUDINARY_URL is set but is not in the form cloudinary://API_KEY:API_SECRET@CLOUD_NAME (check for placeholders or extra text).";
  }
  const missing = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"].filter((k) => !env[k]?.trim());
  if (missing.length < 3) return `Missing ${missing.join(", ")}.`;
  return "CLOUDINARY_URL is not set in this deployment's environment.";
}

/** Cloudinary signature: SHA-1 of the alphabetically sorted `key=value` pairs joined by `&`, plus the secret. */
export function signParams(params: Record<string, string | number>, apiSecret: string): string {
  const payload = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1").update(payload + apiSecret).digest("hex");
}

export function avatarUploadParams(config: CloudinaryConfig, userId: number, now = Date.now()) {
  // The folder goes in the public ID itself, not in `folder`: on accounts in
  // Cloudinary's dynamic folder mode, `folder` no longer prefixes the public ID,
  // so the delivery URL would lose the path that isOwnAvatarUrl checks.
  const params = {
    allowed_formats: "jpg,jpeg,png,webp,gif",
    invalidate: "true",
    overwrite: "true",
    public_id: `${AVATAR_FOLDER}/user_${userId}`,
    timestamp: Math.floor(now / 1000),
    transformation: "c_fill,g_face,w_400,h_400,q_auto,f_webp",
  };
  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${config.cloudName}/image/upload`,
    apiKey: config.apiKey,
    signature: signParams(params, config.apiSecret),
    params,
  };
}

/** Only accept avatar URLs that point at this account's avatar folder. */
export function isOwnAvatarUrl(url: string, config: CloudinaryConfig, userId: number): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "res.cloudinary.com" &&
      parsed.pathname.startsWith(`/${config.cloudName}/image/upload/`) &&
      parsed.pathname.includes(`/${AVATAR_FOLDER}/user_${userId}.`)
    );
  } catch {
    return false;
  }
}
