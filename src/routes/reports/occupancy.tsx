import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/reports/occupancy")({
  head: () => ({ meta: [{ title: "Occupancy Report — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Occupancy Report" />
      <PlaceholderCard title="Occupancy Report" />
    </>
  );
}
