import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/time-clock")({
  head: () => ({
    meta: [{ title: "Time Clock — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Time Clock" />
      <PlaceholderCard title="Time Clock" />
    </>
  );
}
