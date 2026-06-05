import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/residents")({
  head: () => ({
    meta: [{ title: "Directory — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Directory" />
      <PlaceholderCard title="Directory" />
    </>
  );
}
