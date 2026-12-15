/** Self-scheduling tokens: 32 random bytes, stored as a hash for lookup and encrypted so staff can copy the link again. */
import { createHash, randomBytes } from "node:crypto";
import { appUrl } from "../env";
import { decryptText, encryptText } from "../security/crypto";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
export const aadToken = (interviewId: string) => `interview_token:${interviewId}`;

export function mintToken(interviewId: string) {
  const token = newToken();
  return { token, hash: hashToken(token), enc: encryptText(token, aadToken(interviewId)) };
}
export const openToken = (enc: string | null, interviewId: string): string | null =>
  enc ? decryptText(enc, aadToken(interviewId)) : null;
export const scheduleLink = (token: string) => `${appUrl()}/schedule/${token}`;
