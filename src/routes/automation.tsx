import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/automation")({
  head: () => ({
    meta: [{ title: "Invoice Automation — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Invoice Automation" />
      <PlaceholderCard title="Invoice Automation" />
    </>
  );
}
