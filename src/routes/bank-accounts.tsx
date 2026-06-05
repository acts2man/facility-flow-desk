import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/bank-accounts")({
  head: () => ({
    meta: [{ title: "Bank Accounts — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Bank Accounts" />
      <PlaceholderCard title="Bank Accounts" />
    </>
  );
}
