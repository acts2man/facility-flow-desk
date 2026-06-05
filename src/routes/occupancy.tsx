import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/occupancy")({
  head: () => ({
    meta: [{ title: "Occupancy — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Occupancy" />
      <PlaceholderCard title="Occupancy" />
    </>
  );
}
