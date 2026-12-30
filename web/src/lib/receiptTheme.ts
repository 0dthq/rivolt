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
    ground: "#05070a",
    paper: "#1a1e25",
    ink: "#f3f4f6",
    muted: "#a7adb8",
    rule: "#5b6270",
    wayOut: "#34d399",
    wayBack: "#60a5fa",
    mapLand: "#0d1014",
    mapWater: "#16293f",
    mapCountry: "#6b7280",
    mapBorder: "#4b5563",
    mapHighway: "#6f5a32",
    mapMajor: "#363d48",
    mapState: "#9ca3af",
    mapCity: "#e5e7eb",
    mapHalo: "#0d1014",
    mapCasing: "#0d1014",
    creditGround: "#0d1014",
    creditInk: "#a7adb8",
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
