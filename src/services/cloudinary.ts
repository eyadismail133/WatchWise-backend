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

/** Reads CLOUDINARY_URL (cloudinary://key:secret@cloud) or the three separate variables. */
export function readCloudinaryConfig(env: NodeJS.ProcessEnv = process.env): CloudinaryConfig | null {
  const url = env.CLOUDINARY_URL?.trim();
  if (url) {
    const match = /^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/.exec(url);
    if (match) return { apiKey: match[1], apiSecret: match[2], cloudName: match[3] };
  }
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  if (cloudName && apiKey && apiSecret) return { cloudName, apiKey, apiSecret };
  return null;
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
