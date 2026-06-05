import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/billing-contacts")({
  head: () => ({
    meta: [{ title: "Billing Contacts — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Billing Contacts" />
      <PlaceholderCard title="Billing Contacts" />
    </>
  );
}
