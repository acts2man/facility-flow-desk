import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/admissions-packets")({
  head: () => ({ meta: [{ title: "Admissions Packets — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Admissions Packets" />
      <PlaceholderCard title="Admissions Packets" />
    </>
  );
}
