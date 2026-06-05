import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/test-billing-run")({
  head: () => ({
    meta: [{ title: "Test Billing Run — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Test Billing Run" />
      <PlaceholderCard title="Test Billing Run" />
    </>
  );
}
