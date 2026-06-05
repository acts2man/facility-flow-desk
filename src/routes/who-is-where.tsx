import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/who-is-where")({
  head: () => ({
    meta: [{ title: "Who Is Where — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Who Is Where" />
      <PlaceholderCard title="Who Is Where" />
    </>
  );
}
