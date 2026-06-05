import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/reports")({
  head: () => ({
    meta: [{ title: "Reports — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Reports" />
      <PlaceholderCard title="Reports" />
    </>
  );
}
