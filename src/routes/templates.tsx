import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/templates")({
  head: () => ({ meta: [{ title: "Templates — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Templates" />
      <PlaceholderCard title="Templates" />
    </>
  );
}
