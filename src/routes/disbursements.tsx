import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/disbursements")({
  head: () => ({
    meta: [{ title: "Payroll & Disbursements — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Payroll & Disbursements" />
      <PlaceholderCard title="Payroll & Disbursements" />
    </>
  );
}
