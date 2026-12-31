import { expect, it } from "vitest";
import { socChange } from "./format";

it("never subtracts from an unknown battery level", () => {
  expect(socChange(80, 0)).toBe(0);
  expect(socChange(0, 80)).toBe(0);
  expect(socChange(80, 30)).toBe(-50);
});
