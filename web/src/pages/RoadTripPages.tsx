import { lazy } from "react";
import { Route, Routes } from "react-router-dom";
import { useDesignPreview } from "../lib/config";
import { inDemo } from "../lib/demo";
import { pageLoaders } from "../lib/pageLoaders";
import TripPickerPage from "./TripPickerPage";
import WholeTripPage from "./WholeTripPage";

const NotFoundPage = lazy(pageLoaders.notFound);

// Everything under /activity/trips, in one chunk: the whole-trip page, and making and changing an own road trip. Preview only: without the design
// keys (whole_trip; own_trips as well for the picker) an address is a 404, as on the server.
export default function RoadTripPages() {
  const whole = useDesignPreview("whole_trip");
  const own = useDesignPreview("own_trips") && whole && !inDemo(); // the demo is read only
  const picker = own ? <TripPickerPage /> : <NotFoundPage />;
  return (
    <Routes>
      <Route path="new" element={picker} />
      <Route path=":id/edit" element={picker} />
      <Route path=":id" element={whole ? <WholeTripPage /> : <NotFoundPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
