import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/compliance")({
  head: () => ({
    meta: [{ title: "Compliance — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Compliance" />
      <PlaceholderCard title="Compliance" />
    </>
  );
}
