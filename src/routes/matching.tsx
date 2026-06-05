import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/matching")({
  head: () => ({
    meta: [{ title: "Matching — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Matching" />
      <PlaceholderCard title="Matching" />
    </>
  );
}
