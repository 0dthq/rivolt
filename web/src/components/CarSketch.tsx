import { R1S, R1T } from "./carSketchArt";
import { Icon, chargingSelectedIcon } from "../icons";

// Side-view line drawing shown when a vehicle has no Rivian picture, or the picture fails to load.
// R1T for model R1T, R1S for R1S and anything else. The drawing reads --car-* variables (see index.css),
// so one file serves both themes. The drawings are JSX in carSketchArt.tsx.
export function CarSketch({
  model,
  charging = false,
  className = "",
}: {
  model?: string | null;
  charging?: boolean;
  className?: string;
}) {
  const isR1T = model?.trim().toUpperCase() === "R1T";
  return (
    <div
      data-testid="now-car-sketch"
      data-model={isR1T ? "R1T" : "R1S"}
      className={`relative w-full max-w-[220px] [&>svg:first-child]:h-auto [&>svg:first-child]:w-full ${className}`}
    >
      {isR1T ? <R1T /> : <R1S />}
      {charging && (
        <span aria-hidden="true" className="absolute right-[22%] top-[10%] flex aspect-square w-[11%] items-center justify-center rounded-full bg-emerald-500 text-[#06080C]">
          <Icon svg={chargingSelectedIcon} size="65%" />
        </span>
      )}
    </div>
  );
}
