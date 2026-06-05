import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/billing-profiles")({
  head: () => ({
    meta: [{ title: "Billing Profiles — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Billing Profiles" />
      <PlaceholderCard title="Billing Profiles" />
    </>
  );
}
