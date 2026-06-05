import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/reports/custom")({
  head: () => ({ meta: [{ title: "Custom Reports — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Custom Reports" />
      <PlaceholderCard title="Custom Reports" />
    </>
  );
}
