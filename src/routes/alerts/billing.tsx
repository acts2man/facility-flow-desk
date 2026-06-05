import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/alerts/billing")({
  head: () => ({ meta: [{ title: "Billing Alerts — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Billing Alerts" />
      <PlaceholderCard title="Billing Alerts" />
    </>
  );
}
