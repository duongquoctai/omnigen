import crypto from "node:crypto";

import { cookies } from "next/headers";

import { getUserById } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";
import { resolveAuthSecret } from "@/platform/auth-secret";
import { SessionPayload, UserSafeProfile } from "@/types/lachvid";

export { hashPassword, verifyPassword };

export const AUTH_COOKIE_NAME = "lachvid_token"; // 30 ngày
const SECRET_KEY = resolveAuthSecret();

/**
 * Giải mã và kiểm tra tính hợp lệ của session token
 */
export function verifySessionToken(token: string): SessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, signature] = parts;

  try {
    const expectedSignature = crypto
      .createHmac("sha256", SECRET_KEY)
      .update(payloadB64)
      .digest("base64url");

    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as SessionPayload;

    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Lấy user hiện tại từ cookie trong Route handler hoặc Server Component
 */
export async function getCurrentUser(): Promise<UserSafeProfile | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) return null;

    const payload = verifySessionToken(token);
    if (!payload) return null;

    const user = await getUserById(payload.userId);
    if (!user) return null;

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  } catch {
    return null;
  }
}
