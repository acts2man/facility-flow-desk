import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/security/phi-access")({
  head: () => ({ meta: [{ title: "PHI Access — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="PHI Access" />
      <PlaceholderCard title="PHI Access" />
    </>
  );
}
