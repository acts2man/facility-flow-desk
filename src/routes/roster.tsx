import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/roster")({
  head: () => ({
    meta: [{ title: "Roster — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Roster" />
      <PlaceholderCard title="Roster" />
    </>
  );
}
