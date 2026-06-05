import { createFileRoute } from "@tanstack/react-router";
import {
  Bell,
  Building2,
  Users,
  BedDouble,
  Gauge,
  DollarSign,
  FileSpreadsheet,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { PageHeader } from "@/components/app/PageHeader";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Executive Dashboard — Sacramento Senior Care" },
      { name: "description", content: "Company-wide operations overview for Sacramento Senior Care." },
    ],
  }),
  component: Index,
});

type Stat = {
  label: string;
  value: string;
  icon: LucideIcon;
  accent?: boolean;
};

const occupancy: Stat[] = [
  { label: "Facilities", value: "30", icon: Building2 },
  { label: "Active Residents", value: "191", icon: Users, accent: true },
  { label: "Beds Occupied", value: "191/209", icon: BedDouble },
  { label: "Occupancy", value: "91%", icon: Gauge },
];

const revenue: Stat[] = [
  { label: "Total Charges", value: "$0", icon: DollarSign },
  { label: "Active Billing Profiles", value: "302", icon: FileSpreadsheet },
  { label: "All Residents", value: "184", icon: UserCheck },
];

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </div>
  );
}

function StatCard({ stat }: { stat: Stat }) {
  const Icon = stat.icon;
  return (
    <div className="flex items-center gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div
        className={cn(
          "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg",
          stat.accent ? "bg-primary text-primary-foreground" : "bg-blue-50 text-primary",
        )}
      >
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{stat.label}</div>
        <div className="mt-0.5 text-2xl font-semibold tracking-tight text-foreground">
          {stat.value}
        </div>
      </div>
    </div>
  );
}

function Index() {
  return (
    <>
      <PageHeader
        title="Executive Dashboard"
        subtitle="Company-wide operations overview — full visibility"
      />

      <section className="mb-8">
        <SectionLabel>My Follow-ups</SectionLabel>
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-primary">
              <Bell className="h-4 w-4" />
            </div>
            <div className="text-sm font-medium text-foreground">My Follow-ups</div>
          </div>
          <div className="mt-4 text-sm text-muted-foreground">
            No open follow-ups. You're all caught up.
          </div>
        </div>
      </section>

      <section className="mb-8">
        <SectionLabel>Occupancy</SectionLabel>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {occupancy.map((s) => (
            <StatCard key={s.label} stat={s} />
          ))}
        </div>
      </section>

      <section>
        <SectionLabel>Revenue — This Month</SectionLabel>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {revenue.map((s) => (
            <StatCard key={s.label} stat={s} />
          ))}
        </div>
      </section>
    </>
  );
}
