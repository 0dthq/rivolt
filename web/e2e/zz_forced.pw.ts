import { test, expect } from "@playwright/test";

test("forced failure", () => {
  expect(1).toBe(2);
});

test("forced second try", ({ browserName }, info) => {
  void browserName;
  expect(info.retry).toBe(1);
});

test("forced pass", () => {});
