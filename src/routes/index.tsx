import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app/PageHeader";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Dashboard — Sacramento Senior Care" },
      { name: "description", content: "Operations dashboard for Sacramento Senior Care." },
    ],
  }),
  component: Index,
});

const stats = [
  { label: "Active Residents", value: "—" },
  { label: "Open Beds", value: "—" },
  { label: "Outstanding AR", value: "—" },
  { label: "Pending Admissions", value: "—" },
];

function Index() {
  return (
    <>
      <PageHeader title="Dashboard" subtitle="Operations overview for Sacramento Senior Care." />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div
            key={s.label}
            className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {s.label}
            </div>
            <div className="mt-2 text-2xl font-semibold text-foreground">{s.value}</div>
          </div>
        ))}
      </div>
    </>
  );
}
