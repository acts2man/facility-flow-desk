import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/partners")({
  head: () => ({
    meta: [{ title: "Partner Facilities — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Partner Facilities" />
      <PlaceholderCard title="Partner Facilities" />
    </>
  );
}
