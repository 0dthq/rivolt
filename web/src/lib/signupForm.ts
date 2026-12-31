import type { ApiError } from "./api";

// What the website's sign-up page and the app's share.

// A 429 from the edge (Cloudflare's rate rule answers with plain text such as "error code: 1015")
// has no JSON body of ours: say what to do instead of "Error 429".
const TOO_MANY = "Too many tries. Wait a minute and try again.";
export const apiMessage = (err: ApiError): string => {
  const msg = (err.body as { error?: string } | null)?.error;
  if (typeof msg === "string" && msg.length > 0) return msg;
  return err.status === 429 ? TOO_MANY : `Error ${err.status}`;
};

// Password complexity rules — must mirror backend validatePassword in
// internal/api/signup.go so the live checklist and the server agree.
export const passwordRules = [
  { id: "len", label: "At least 12 characters", test: (p: string) => p.length >= 12 },
  { id: "upper", label: "One uppercase letter", test: (p: string) => /[A-Z]/.test(p) },
  { id: "lower", label: "One lowercase letter", test: (p: string) => /[a-z]/.test(p) },
  { id: "digit", label: "One digit", test: (p: string) => /[0-9]/.test(p) },
  { id: "special", label: "One special character", test: (p: string) => /[^A-Za-z0-9]/.test(p) },
];
