// "Which charger was this?" (design key named_chargers): one line on the charge page for a fast charge away from home where neither the
// charger nor its network is known, also after a price was typed. Never a popup. "Don't ask" is for this charge only, and leaves a link to
// name it after all. Where something is known, only a quiet link to say otherwise.
// The name is all that's needed.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type Charge, type ChargerChoice } from "../lib/api";

const input = "w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-sm text-neutral-100 focus:border-emerald-500/60 focus:outline-hidden";
const link = "underline underline-offset-2 hover:text-neutral-100";

export function WhichCharger({ charge }: { charge: Charge }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [network, setNetwork] = useState("");
  const [ownID, setOwnID] = useState("");
  const [fill, setFill] = useState(false);
  const choices = useQuery({ queryKey: ["charger-choices", charge.ID], queryFn: () => backend.chargerChoices(charge.ID), enabled: open || !!charge.charger_ask });
  // What the last save did here: the charger, how many earlier charges got its name, and how many still could.
  const [after, setAfter] = useState<{ id: string; filled: number; earlier: number } | null>(null);
  const done = () => {
    setOpen(false);
    for (const key of ["charges", "charge", "ledger", "own-chargers", "charger-choices"]) qc.invalidateQueries({ queryKey: [key] });
  };
  const save = useMutation({
    mutationFn: () => backend.nameCharger(charge.ID, ownID ? { own_id: ownID, fill_earlier: fill } : { name: name.trim(), network: network.trim(), fill_earlier: fill }),
    onSuccess: (r) => {
      setAfter({ id: r.charger_id, filled: r.filled, earlier: fill ? 0 : (choices.data?.earlier ?? 0) });
      done();
    },
  });
  const fillRest = useMutation({
    mutationFn: () => backend.nameCharger(charge.ID, { own_id: after!.id, fill_earlier: true }),
    onSuccess: (r) => {
      setAfter({ id: after!.id, filled: r.filled, earlier: 0 });
      done();
    },
  });
  const undo = useMutation({
    mutationFn: () => backend.unfillOwnCharger(after!.id),
    onSuccess: () => {
      setAfter(null);
      done();
    },
  });
  // "Probably at X": one tap for yes. The server guesses only where no listed charger is near.
  const guesses = choices.data?.guesses ?? [];
  const yes = useMutation({
    mutationFn: (guess: string) => backend.nameCharger(charge.ID, { name: guess }),
    onSuccess: (r) => {
      setAfter({ id: r.charger_id, filled: 0, earlier: choices.data?.earlier ?? 0 });
      done();
    },
  });
  // A settled network of the charge is offered in the form, where the person sees it and can change it. Never one a named charger or a
  // guess put there.
  const settled = !charge.charger_name && (charge.cost_source === "user" || charge.cost_source === "rivian" || charge.network_state === "confirmed");
  const openForm = () => {
    if (settled && !network) setNetwork(charge.network ?? "");
    setOpen(true);
  };
  const skip = useMutation({ mutationFn: () => backend.skipChargerQuestion(charge.ID), onSuccess: done });

  const known = charge.charger_name || charge.charger_listed;
  if (!known && !charge.charger_ask && !charge.charger_skipped && !charge.charger_offer) return null;
  const pick = (c: ChargerChoice) => {
    setOwnID(c.own_id ?? "");
    setName(c.name);
    setNetwork(c.network ?? "");
  };
  const earlier = choices.data?.earlier ?? 0;
  // "Somewhere else" turned the first guess down: offer the others.
  const others = choices.data?.likely ? guesses.slice(1) : guesses;

  return (
    <div data-which-charger className="-mt-2 text-sm">
      {!open && (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {charge.charger_offer && !charge.charger_name ? (
            // A bill's charger is shown in its own line above; a network alone, or a try that added nothing, leaves the name open.
            <button type="button" onClick={openForm} className={`text-xs text-neutral-400 ${link}`}>
              {charge.charger_offer === "billed" ? "Not this one?" : "Name the charger"}
            </button>
          ) : charge.charger_skipped && !charge.charger_name ? (
            <>
              <span className="text-xs text-neutral-500">Not asking about this charge.</span>
              <button type="button" onClick={openForm} className={`text-xs text-neutral-400 ${link}`}>
                Name the charger
              </button>
            </>
          ) : known ? (
            <>
              <span className="min-w-0 break-words text-neutral-200">{known}</span>
              <button type="button" onClick={openForm} className={`text-xs text-neutral-400 ${link}`}>
                Not this one?
              </button>
            </>
          ) : (
            <>
              {guesses.length > 0 && choices.data?.likely ? (
                <>
                  <span className="min-w-0 break-words text-neutral-200">Probably at {guesses[0]}. Is that right?</span>
                  <button type="button" onClick={() => yes.mutate(guesses[0])} disabled={yes.isPending} className="rounded-md bg-emerald-600 px-3 py-0.5 text-sm text-white disabled:opacity-50">
                    Yes
                  </button>
                  <button type="button" onClick={openForm} className={`text-xs text-neutral-400 ${link}`}>
                    Somewhere else
                  </button>
                </>
              ) : guesses.length > 0 ? (
                // Not sure enough to claim one: up to three names at once, best first; a tap saves.
                <>
                  <span className="w-full text-neutral-200">Which charger was this?</span>
                  {guesses.map((g) => (
                    <button key={g} type="button" onClick={() => yes.mutate(g)} disabled={yes.isPending} className="max-w-full break-words rounded-full border border-neutral-700 px-3 py-1 text-left text-sm text-neutral-200 hover:border-emerald-500 disabled:opacity-50">
                      {g}
                    </button>
                  ))}
                </>
              ) : (
                <button type="button" onClick={openForm} className={`text-neutral-200 ${link}`}>
                  Which charger was this?
                </button>
              )}
              {/* Under several names these get their own line, or a link beside the last one reads as one more name. */}
              <span className={guesses.length > 0 && !choices.data?.likely ? "flex w-full flex-wrap items-baseline gap-x-3" : "contents"}>
                {guesses.length > 0 && !choices.data?.likely && (
                  <button type="button" onClick={openForm} className={`text-xs text-neutral-400 ${link}`}>
                    Somewhere else
                  </button>
                )}
                <button type="button" onClick={() => skip.mutate()} disabled={skip.isPending} className={`text-xs text-neutral-500 ${link}`}>
                  Don't ask for this charge
                </button>
              </span>
              {guesses.length > 0 && (
                <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener noreferrer" className="w-full text-[11px] text-neutral-600 hover:text-neutral-400">
                  Business names: Overture Maps
                </a>
              )}
            </>
          )}
        </p>
      )}
      {!open && charge.charger_name && after && after.earlier > 0 && (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-neutral-300">
          <span>
            {after.earlier} earlier {after.earlier === 1 ? "charge was" : "charges were"} at this spot. Name {after.earlier === 1 ? "it" : "them"} too? Prices stay.
          </span>
          <button type="button" onClick={() => fillRest.mutate()} disabled={fillRest.isPending} className={`text-neutral-100 ${link}`}>
            Name {after.earlier === 1 ? "it" : "them"}
          </button>
        </p>
      )}
      {!open && after && after.filled > 0 && (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-neutral-300">
          <span>
            Named {after.filled} earlier {after.filled === 1 ? "charge" : "charges"} too.
          </span>
          <button type="button" onClick={() => undo.mutate()} disabled={undo.isPending} className={link}>
            Undo
          </button>
        </p>
      )}
      {open && (
        <form
          className="space-y-3 rounded-lg border border-neutral-800 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ownID || name.trim()) save.mutate();
          }}
        >
          <p className="text-neutral-200">Which charger was this?</p>
          {others.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Places nearby">
              {others.map((g) => (
                <button key={g} type="button" onClick={() => pick({ name: g })} aria-pressed={name === g} className="rounded-full border border-neutral-700 px-3 py-1 text-xs text-neutral-300 aria-pressed:border-emerald-500 aria-pressed:text-emerald-300">
                  {g}
                </button>
              ))}
            </div>
          )}
          {(choices.data?.choices.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Chargers known nearby">
              {choices.data!.choices.map((c) => (
                <button
                  key={c.own_id ?? c.name}
                  type="button"
                  onClick={() => pick(c)}
                  aria-pressed={name === c.name}
                  className="rounded-full border border-neutral-700 px-3 py-1 text-xs text-neutral-300 aria-pressed:border-emerald-500 aria-pressed:text-emerald-300"
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-neutral-400">Name</span>
              <input
                className={input}
                value={name}
                maxLength={80}
                onChange={(e) => {
                  setName(e.target.value);
                  setOwnID("");
                }}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-neutral-400">Network (optional)</span>
              <input className={input} value={network} maxLength={40} disabled={!!ownID} onChange={(e) => setNetwork(e.target.value)} />
            </label>
          </div>
          {earlier > 0 && (
            <label className="flex items-start gap-2 text-neutral-300">
              <input type="checkbox" checked={fill} onChange={(e) => setFill(e.target.checked)} className="mt-1" />
              <span>
                Also name {earlier} earlier {earlier === 1 ? "charge" : "charges"} at this spot. Prices stay as they are, and you can undo it in Settings.
              </span>
            </label>
          )}
          <p className="text-xs text-neutral-500">Only you see this name.</p>
          {save.isError && <p className="text-xs text-rose-300">Couldn't save. {(save.error as Error).message}</p>}
          <div className="flex gap-3">
            <button type="submit" disabled={save.isPending || (!ownID && !name.trim())} className="rounded-md bg-emerald-600 px-3 py-1 text-sm text-white disabled:opacity-50">
              Save
            </button>
            <button type="button" onClick={() => setOpen(false)} className={`text-xs text-neutral-400 ${link}`}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
