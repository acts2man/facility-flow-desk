import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/scheduling")({
  head: () => ({
    meta: [{ title: "Scheduling — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Scheduling" />
      <PlaceholderCard title="Scheduling" />
    </>
  );
}
