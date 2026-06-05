import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/bed-lease")({
  head: () => ({
    meta: [{ title: "Bed Lease — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Bed Lease" />
      <PlaceholderCard title="Bed Lease" />
    </>
  );
}
