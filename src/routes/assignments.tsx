import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/assignments")({
  head: () => ({
    meta: [{ title: "Assignments — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Assignments" />
      <PlaceholderCard title="Assignments" />
    </>
  );
}
