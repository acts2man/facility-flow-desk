import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/admissions")({
  head: () => ({
    meta: [{ title: "Admissions — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Admissions" />
      <PlaceholderCard title="Admissions" />
    </>
  );
}
