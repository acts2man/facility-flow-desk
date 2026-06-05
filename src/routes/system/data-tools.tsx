import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/system/data-tools")({
  head: () => ({ meta: [{ title: "Data Tools — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Data Tools" />
      <PlaceholderCard title="Data Tools" />
    </>
  );
}
