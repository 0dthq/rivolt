import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend } from "../lib/api";
import { useSelectedVehicle } from "../lib/selectedVehicle";
import { LockedVehicleNotice } from "./LockedVehicle";
import { ErrorBox, PageHeader, Spinner } from "./ui";
import { VehiclePicker } from "./VehiclePicker";
import { Icon, backIcon } from "../icons";

// The frame of a service page (report, visits): its header, and the content only for an account that has that part and a vehicle it can open.
export function ServiceShell({
  part,
  title,
  subtitle,
  connect,
  children,
}: {
  part: "prep" | "tracker";
  title: string;
  subtitle: string;
  connect: string;
  children: (vehicleID: string) => ReactNode;
}) {
  const enabled = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 1 });
  const vehicles = useQuery({ queryKey: ["rivian", "vehicles"], queryFn: () => backend.vehicles(), staleTime: 5 * 60_000, retry: 1 });
  const { selectedID, select } = useSelectedVehicle(vehicles.data);
  const vehicle = vehicles.data?.find((v) => v.id === selectedID);
  const on = enabled.data?.[part] === true;

  let body;
  if (enabled.isLoading || (on && vehicles.isLoading)) body = <Spinner />;
  else if (enabled.isError || vehicles.isError) body = <ErrorBox title="Couldn't load this page" detail="Try again in a moment." />;
  else if (!on) body = <p className="text-sm text-neutral-400">This page isn't available on your account.</p>;
  else if (!selectedID) body = <p className="text-sm text-neutral-400">{connect}</p>;
  else if (vehicle?.pro_locked) body = <LockedVehicleNotice name={vehicle.name || undefined} />;
  else body = children(selectedID);
  return (
    <div className="space-y-4" data-service-page={part}>
      <Link to="/truck" className="text-sm text-neutral-400 hover:text-neutral-200">
        <Icon svg={backIcon} /> Truck
      </Link>
      <PageHeader
        title={title}
        subtitle={subtitle}
        wrap
        actions={on ? <VehiclePicker vehicles={vehicles.data ?? []} selectedID={selectedID} onChange={select} /> : undefined}
      />
      {body}
    </div>
  );
}
