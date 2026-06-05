import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/reports/census")({
  head: () => ({ meta: [{ title: "Census — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Census" />
      <PlaceholderCard title="Census" />
    </>
  );
}
