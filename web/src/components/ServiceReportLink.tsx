import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend } from "../lib/api";
import { Card } from "./ui";

// The Truck page's way into the service report. Nothing at all while the account doesn't have it.
export function ServiceReportLink() {
  const q = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 0 });
  if (!q.data?.prep) return null;
  return (
    <Card title="Service visit" span="full">
      <p className="text-sm text-neutral-300">Charging trouble? Turn your charging history into a report for your service advisor.</p>
      <Link
        to="/truck/service"
        data-service-link
        className="mt-3 inline-block rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500"
      >
        Prepare a service report
      </Link>
    </Card>
  );
}
