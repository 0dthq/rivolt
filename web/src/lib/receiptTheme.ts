// The receipts' colors, light paper and dark paper (trip, whole trip and drive), and their maps. designTokens.ts takes them from here into
// ios/design/tokens.json, so web and iPhone draw from one source.

export type ReceiptTheme = "light" | "dark";

export const RECEIPT_COLORS = {
  light: {
    ground: "#0a0a0a",
    paper: "#f5f2ea",
    ink: "#171717",
    muted: "#6b6b62",
    rule: "#a8a395",
    wayOut: "#047857",
    wayBack: "#2563eb",
    mapLand: "#E9EBE6",
    mapWater: "#A9CBE3",
    mapCountry: "#6B7280",
    mapBorder: "#8A919C",
    mapHighway: "#C9A25E",
    mapMajor: "#CFCBBE",
    mapState: "#6B7280",
    mapCity: "#1F2937",
    mapHalo: "#F7F8F5",
    mapCasing: "#FFFFFF",
    creditGround: "#F7F8F5",
    creditInk: "#525252",
  },
  dark: {
    ground: "#0a0a0a",
    paper: "#2b2a25",
    ink: "#f2efe6",
    muted: "#b3b0a2",
    rule: "#77746a",
    wayOut: "#34d399",
    wayBack: "#60a5fa",
    mapLand: "#1a1d1b",
    mapWater: "#1c3147",
    mapCountry: "#6b7280",
    mapBorder: "#565d68",
    mapHighway: "#6f5a32",
    mapMajor: "#43433e",
    mapState: "#9ca3af",
    mapCity: "#e5e7eb",
    mapHalo: "#1a1d1b",
    mapCasing: "#1a1d1b",
    creditGround: "#1a1d1b",
    creditInk: "#b3b0a2",
  },
} as const;

const KEY = "rivolt.receiptTheme";

/** The paper last chosen on this device; light until one is chosen. */
export function rememberedReceiptTheme(): ReceiptTheme {
  try {
    return window.localStorage.getItem(KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
export function rememberReceiptTheme(theme: ReceiptTheme) {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    /* private mode: the next open starts light */
  }
}
