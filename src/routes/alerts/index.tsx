import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/alerts/")({
  head: () => ({ meta: [{ title: "All Alerts — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="All Alerts" />
      <PlaceholderCard title="All Alerts" />
    </>
  );
}
