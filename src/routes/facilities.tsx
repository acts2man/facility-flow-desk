import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/facilities")({
  head: () => ({
    meta: [{ title: "Care Homes — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Care Homes" />
      <PlaceholderCard title="Care Homes" />
    </>
  );
}
