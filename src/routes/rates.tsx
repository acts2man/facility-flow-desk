import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/rates")({
  head: () => ({
    meta: [{ title: "Rates & Fees — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Rates & Fees" />
      <PlaceholderCard title="Rates & Fees" />
    </>
  );
}
