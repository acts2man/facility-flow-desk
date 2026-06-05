import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/licensing")({
  head: () => ({
    meta: [{ title: "Licensing — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Licensing" />
      <PlaceholderCard title="Licensing" />
    </>
  );
}
