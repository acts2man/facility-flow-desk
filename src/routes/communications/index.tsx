import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/communications/")({
  head: () => ({ meta: [{ title: "Inbox — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Inbox" />
      <PlaceholderCard title="Inbox" />
    </>
  );
}
