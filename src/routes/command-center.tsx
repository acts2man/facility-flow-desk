import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/command-center")({
  head: () => ({
    meta: [{ title: "Command Center — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Command Center" />
      <PlaceholderCard title="Command Center" />
    </>
  );
}
