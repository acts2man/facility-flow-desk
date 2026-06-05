import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/invoices")({
  head: () => ({
    meta: [{ title: "Invoices — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Invoices" />
      <PlaceholderCard title="Invoices" />
    </>
  );
}
