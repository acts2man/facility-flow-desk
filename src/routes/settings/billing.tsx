import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/settings/billing")({
  head: () => ({ meta: [{ title: "Billing Settings — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Billing Settings" />
      <PlaceholderCard title="Billing Settings" />
    </>
  );
}
