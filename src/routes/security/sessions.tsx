import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/security/sessions")({
  head: () => ({ meta: [{ title: "Sessions — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Sessions" />
      <PlaceholderCard title="Sessions" />
    </>
  );
}
