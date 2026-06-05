import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/pto")({
  head: () => ({
    meta: [{ title: "PTO — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="PTO" />
      <PlaceholderCard title="PTO" />
    </>
  );
}
