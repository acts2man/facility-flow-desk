import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, PlaceholderCard } from "@/components/app/PageHeader";

export const Route = createFileRoute("/security/login-events")({
  head: () => ({ meta: [{ title: "Login Events — Sacramento Senior Care" }] }),
  component: Page,
});

function Page() {
  return (
    <>
      <PageHeader title="Login Events" />
      <PlaceholderCard title="Login Events" />
    </>
  );
}
