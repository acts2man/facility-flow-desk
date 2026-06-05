import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/rooms")({
  head: () => ({
    meta: [{ title: "Room Management — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Room Management" />
      <PlaceholderCard title="Room Management" />
    </>
  );
}
