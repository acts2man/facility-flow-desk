import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/finance-reports")({
  head: () => ({
    meta: [{ title: "Finance Reports — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Finance Reports" />
      <PlaceholderCard title="Finance Reports" />
    </>
  );
}
