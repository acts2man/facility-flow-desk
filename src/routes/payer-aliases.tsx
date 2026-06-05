import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/payer-aliases")({
  head: () => ({
    meta: [{ title: "Payer Aliases — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Payer Aliases" />
      <PlaceholderCard title="Payer Aliases" />
    </>
  );
}
