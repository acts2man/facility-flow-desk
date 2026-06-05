import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/hospitalized")({
  head: () => ({
    meta: [{ title: "Hospitalized — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Hospitalized" />
      <PlaceholderCard title="Hospitalized" />
    </>
  );
}
