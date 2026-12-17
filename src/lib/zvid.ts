import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { OUTPUTS_DIR } from "@/lib/store";

/**
 * Downloads a completed Zvid CDN video to `/data/outputs/{jobId}.mp4`
 * so the user never loses outputs when Zvid CDN URLs expire (7d Free / 30d Hobby).
 */
export async function persistRemoteVideoLocally(
  jobId: string,
  remoteUrl: string,
): Promise<string | null> {
  try {
    if (!fs.existsSync(OUTPUTS_DIR)) {
      fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
    }
    const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
    const fileName = `${safeId}.mp4`;
    const filePath = path.join(OUTPUTS_DIR, fileName);

    if (fs.existsSync(filePath) && fs.statSync(filePath).size > 1024) {
      return `/api/media/outputs/${fileName}`;
    }

    const res = await fetch(remoteUrl);
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
    return `/api/media/outputs/${fileName}`;
  } catch {
    return null;
  }
}

/**
 * Verifies Zvid Registered Webhook HMAC-SHA256 signature over `<timestamp>.<rawBody>`
 */
export function verifyZvidWebhookSignature(params: {
  rawBody: Buffer;
  timestampHeader: string;
  signatureHeader: string;
  secret: string;
}): boolean {
  const { rawBody, timestampHeader, signatureHeader, secret } = params;
  if (!/^\d+$/.test(timestampHeader)) return false;
  const seconds = Number(timestampHeader);
  if (!Number.isSafeInteger(seconds)) return false;
  if (Math.abs(Date.now() / 1000 - seconds) > 300) return false; // 5-minute replay window
  if (!/^sha256=[a-f0-9]{64}$/i.test(signatureHeader)) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(timestampHeader + ".")
    .update(rawBody)
    .digest();
  const received = Buffer.from(signatureHeader.slice(7), "hex");
  if (received.length !== expected.length) return false;
  return crypto.timingSafeEqual(received, expected);
}
