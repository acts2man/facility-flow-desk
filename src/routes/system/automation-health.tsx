import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/system/automation-health")({
  head: () => ({ meta: [{ title: "Automation Health — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Automation Health" />
      <PlaceholderCard title="Automation Health" />
    </>
  );
}
