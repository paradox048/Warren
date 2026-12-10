import { Suspense } from "react";
import { SeriesDetail } from "@/components/series-detail";

/** The id is read in the browser, so the page's shell can be sent before it is known. */
export default function SeriesPage() {
  return (
    <Suspense fallback={null}>
      <SeriesDetail />
    </Suspense>
  );
}
