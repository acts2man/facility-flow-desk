import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/expense-coding")({
  head: () => ({
    meta: [{ title: "Expense Coding — Sacramento Senior Care" }],
  }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Expense Coding" />
      <PlaceholderCard title="Expense Coding" />
    </>
  );
}
