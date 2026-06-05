import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/communications/contacts")({
  head: () => ({ meta: [{ title: "Communication Contacts — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Communication Contacts" />
      <PlaceholderCard title="Communication Contacts" />
    </>
  );
}
