import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/leads")({
  head: () => ({
    meta: [{ title: "Leads — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Leads" />
      <PlaceholderCard title="Leads" />
    </>
  );
}
