import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/transfers")({
  head: () => ({
    meta: [{ title: "Transfers — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Transfers" />
      <PlaceholderCard title="Transfers" />
    </>
  );
}
