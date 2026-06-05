import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/staff")({
  head: () => ({
    meta: [{ title: "Staff Directory — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Staff Directory" />
      <PlaceholderCard title="Staff Directory" />
    </>
  );
}
