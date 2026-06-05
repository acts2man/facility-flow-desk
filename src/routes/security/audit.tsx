import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/security/audit")({
  head: () => ({ meta: [{ title: "Audit Log — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Audit Log" />
      <PlaceholderCard title="Audit Log" />
    </>
  );
}
