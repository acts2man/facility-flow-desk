import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/payments")({
  head: () => ({
    meta: [{ title: "Payments — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Payments" />
      <PlaceholderCard title="Payments" />
    </>
  );
}
