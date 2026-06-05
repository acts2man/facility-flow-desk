import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/pipeline")({
  head: () => ({
    meta: [{ title: "Pipeline — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Pipeline" />
      <PlaceholderCard title="Pipeline" />
    </>
  );
}
