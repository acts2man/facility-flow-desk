import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/alerts/collections")({
  head: () => ({ meta: [{ title: "Alerts Collections — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Alerts Collections" />
      <PlaceholderCard title="Alerts Collections" />
    </>
  );
}
