import { useCallback, useState } from "react";
import type { Drive, MilestoneItem } from "../lib/api";
import { inDemo } from "../lib/demo";
import { buildMilestoneShareModel, shareFileName } from "../lib/shareCard";
import { DriveReceiptSheet } from "./DriveReceiptSheet";
import { ShareSheet } from "./ShareSheet";

const link = "text-xs text-neutral-300 hover:text-emerald-300";

// "Share drive" on a drive: opens its receipt (DriveReceiptSheet).
export function ShareTripButton({ drive }: { drive: Drive }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={link}>
        Share drive
      </button>
      {open && <DriveReceiptSheet drive={drive} onClose={() => setOpen(false)} />}
    </>
  );
}

// "Share" on a milestone: the server's title and line as a card (never a dollar figure, so no cost toggle).
export function ShareMilestoneButton({ milestone }: { milestone: MilestoneItem }) {
  const [open, setOpen] = useState(false);
  const sample = inDemo();
  const build = useCallback(() => buildMilestoneShareModel(milestone, { sample }), [milestone, sample]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={link}>
        Share
      </button>
      {open && <ShareSheet build={build} fileName={shareFileName("milestone", milestone.achieved_at)} withCostToggle={false} onClose={() => setOpen(false)} />}
    </>
  );
}
