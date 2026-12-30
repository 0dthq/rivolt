import { Link, NavLink } from "react-router-dom";
import type { TabDef, TabKey } from "./tabs";
import { Icon, tabActivityIcon, tabActivitySelectedIcon, tabMoneyIcon, tabMoneySelectedIcon, tabNowIcon, tabNowSelectedIcon, tabPlanIcon, tabPlanSelectedIcon, tabVehicleIcon, tabVehicleSelectedIcon } from "../icons";

// Chrome for the app shell: a bottom tab bar on mobile, a left rail on
// desktop, and a segmented sub-nav for tabs that group several routes.

// Each tab's icon, and the one for the tab that is selected.
const TAB_ICONS: Record<TabKey, [string, string]> = {
  now: [tabNowIcon, tabNowSelectedIcon],
  activity: [tabActivityIcon, tabActivitySelectedIcon],
  money: [tabMoneyIcon, tabMoneySelectedIcon],
  plan: [tabPlanIcon, tabPlanSelectedIcon],
  truck: [tabVehicleIcon, tabVehicleSelectedIcon],
};

function TabIcon({ tab, selected }: { tab: TabKey; selected: boolean }) {
  return <Icon svg={TAB_ICONS[tab][selected ? 1 : 0]} size={22} />;
}

export function BottomTabBar({
  tabs,
  active,
  onPrefetch,
}: {
  tabs: TabDef[];
  active?: TabKey;
  onPrefetch?: (to: string) => void;
}) {
  return (
    <nav
      aria-label="Primary"
      className="app-safe-bottom fixed inset-x-0 bottom-0 z-1100 border-t border-neutral-800 bg-neutral-950/95 backdrop-blur-sm md:hidden"
    >
      <ul className="mx-auto flex max-w-lg items-stretch justify-around">
        {tabs.map((t) => {
          const isActive = t.key === active;
          return (
            <li key={t.key} className="min-w-0 flex-1">
              <Link
                to={t.to}
                aria-current={isActive ? "page" : undefined}
                onTouchStart={() => onPrefetch?.(t.to)}
                onFocus={() => onPrefetch?.(t.to)}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium transition-colors ${
                  isActive ? "text-emerald-300" : "text-neutral-500 hover:text-neutral-200"
                }`}
              >
                <TabIcon tab={t.key} selected={isActive} />
                {/* Narrower than 200 CSS px (Safari's aA 300 %) five labels do not fit: icons only, the label stays the accessible name. */}
                <span className="max-[200px]:sr-only">{t.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function SideRail({
  tabs,
  active,
  onPrefetch,
}: {
  tabs: TabDef[];
  active?: TabKey;
  onPrefetch?: (to: string) => void;
}) {
  return (
    <nav
      aria-label="Primary"
      className="sticky top-20 hidden w-44 shrink-0 self-start py-6 md:block"
    >
      <ul className="space-y-1">
        {tabs.map((t) => {
          const isActive = t.key === active;
          return (
            <li key={t.key}>
              <Link
                to={t.to}
                aria-current={isActive ? "page" : undefined}
                onMouseEnter={() => onPrefetch?.(t.to)}
                onFocus={() => onPrefetch?.(t.to)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
                  isActive
                    ? "bg-neutral-800 text-neutral-100"
                    : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-100"
                }`}
              >
                <span className={isActive ? "text-emerald-300" : ""}>
                  <TabIcon tab={t.key} selected={isActive} />
                </span>
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

// SubNav is the segmented control above pages whose tab groups more
// than one route (Now: Overview/Live, Activity: Drives/Charges,
// Truck: Admin). Hidden when the tab has 0–1 destinations.
export function SubNav({
  tab,
  onPrefetch,
}: {
  tab?: TabDef;
  onPrefetch?: (to: string) => void;
}) {
  if (!tab || tab.subs.length < 2) return null;
  return (
    <nav aria-label={`${tab.label} sections`} className="mb-4">
      <ul className="inline-flex max-w-full flex-wrap rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5">
        {tab.subs.map((s) => (
          <li key={s.to}>
            <NavLink
              to={s.to}
              end={s.end}
              onMouseEnter={() => onPrefetch?.(s.to)}
              onFocus={() => onPrefetch?.(s.to)}
              className={({ isActive }) =>
                `block rounded-md px-3 py-1.5 text-sm transition-colors ${
                  isActive
                    ? "bg-neutral-800 text-neutral-100"
                    : "text-neutral-400 hover:text-neutral-100"
                }`
              }
            >
              {s.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
