import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/move-history")({
  head: () => ({
    meta: [{ title: "Move History — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Move History" />
      <PlaceholderCard title="Move History" />
    </>
  );
}
