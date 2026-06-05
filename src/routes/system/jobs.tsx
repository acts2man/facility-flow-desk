import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/system/jobs")({
  head: () => ({ meta: [{ title: "Background Jobs — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Background Jobs" />
      <PlaceholderCard title="Background Jobs" />
    </>
  );
}
