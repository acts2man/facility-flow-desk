import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/communications/templates")({
  head: () => ({ meta: [{ title: "Communication Templates — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Communication Templates" />
      <PlaceholderCard title="Communication Templates" />
    </>
  );
}
