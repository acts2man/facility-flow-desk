import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/documents")({
  head: () => ({ meta: [{ title: "Document Library — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Document Library" />
      <PlaceholderCard title="Document Library" />
    </>
  );
}
