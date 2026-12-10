import { SeriesDetail } from "@/components/series-detail";

export default async function SeriesPage({ params }: PageProps<"/recurring/[id]">) {
  const { id } = await params;
  return <SeriesDetail id={id} />;
}
