import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/collections")({
  head: () => ({
    meta: [{ title: "Collections — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Collections" />
      <PlaceholderCard title="Collections" />
    </>
  );
}
