import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/reports/revenue")({
  head: () => ({ meta: [{ title: "Revenue Report — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Revenue Report" />
      <PlaceholderCard title="Revenue Report" />
    </>
  );
}
