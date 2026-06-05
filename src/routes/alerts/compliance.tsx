import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/alerts/compliance")({
  head: () => ({ meta: [{ title: "Compliance Alerts — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Compliance Alerts" />
      <PlaceholderCard title="Compliance Alerts" />
    </>
  );
}
