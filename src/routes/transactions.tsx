import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/transactions")({
  head: () => ({
    meta: [{ title: "Transactions — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Transactions" />
      <PlaceholderCard title="Transactions" />
    </>
  );
}
