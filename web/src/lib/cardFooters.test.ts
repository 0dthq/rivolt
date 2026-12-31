import { describe, expect, it } from "vitest";
import { DRIVE_RECEIPT_FOOTER } from "./driveReceipt";
import { RECEIPT_FOOTER } from "./tripReceipt";
import { shareFooterLine } from "./appLink";

// Every shared picture says where the app is: the month, milestone and year cards by naming the App Store (shareFooterLine),
// the receipts and the whole-trip card with the short address.
describe("shared picture footers", () => {
  it("name the app", () => {
    expect(DRIVE_RECEIPT_FOOTER[0]).toBe("Recorded with Rivolt · rivolt.dev/app");
    expect(RECEIPT_FOOTER[0]).toBe("Planned with Rivolt · rivolt.dev/app");
    expect(shareFooterLine("https://apps.apple.com/us/app/rivolt/id1234567890")).toContain("iPhone app");
  });
});
