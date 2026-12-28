import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend } from "../lib/api";
import { Card } from "./ui";

const link = "inline-block rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500";

// The Truck page's way into the service pages. Nothing at all while the account has neither, and it asks Rivian for nothing.
export function ServiceReportLink() {
  const q = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 0 });
  const prep = q.data?.prep === true;
  const tracker = q.data?.tracker === true;
  if (!prep && !tracker) return null;
  return (
    <Card title="Service" span="full">
      {prep && <p className="text-sm text-neutral-300">Charging trouble? Turn your charging history into a report for your service advisor.</p>}
      {!prep && <p className="text-sm text-neutral-300">Your service visits, warranty and maintenance due.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {prep && (
          <Link to="/truck/service" data-service-link className={link}>
            Prepare a service report
          </Link>
        )}
        {tracker && (
          <Link to="/truck/service-visits" data-service-visits-link className={link}>
            See service visits
          </Link>
        )}
      </div>
    </Card>
  );
}
