// @vitest-environment jsdom
import { Suspense } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PlanRouteMap } from "./PlanRouteMap";

vi.mock("./loadTripMap", () => ({
  loadTripMap: async () => ({
    TripRouteMap: ({ route }: { route: { bad?: boolean } }) => {
      if (route.bad) throw new Error("bad route");
      return <p>the map</p>;
    },
  }),
}));

// The result card stays on screen from one plan to the next, so a map that failed for one route must not stay failed for the next.
it("draws the map again for another route after one failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const show = (route: object) => (
    <Suspense fallback={null}>
      <PlanRouteMap box="h-full" route={route as never} />
    </Suspense>
  );
  const { rerender } = render(show({ bad: true }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  rerender(show({}));
  expect(await screen.findByText("the map")).toBeTruthy();
});
