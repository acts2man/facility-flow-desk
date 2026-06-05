import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/app/PageHeader";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/residents/$id")({
  head: () => ({
    meta: [{ title: "Resident — Sacramento Senior Care" }],
  }),
  component: Page,
});

type Resident = {
  id: string;
  first_name: string | null;
  middle_name: string | null;
  last_name: string | null;
};

function Page() {
  const { id } = Route.useParams();
  const [resident, setResident] = useState<Resident | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      const { data } = await supabase
        .from("resident")
        .select("id,first_name,middle_name,last_name")
        .eq("id", id)
        .maybeSingle();
      if (!active) return;
      setResident((data as Resident) ?? null);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [id]);

  const name = resident
    ? [resident.first_name, resident.middle_name, resident.last_name]
        .filter(Boolean)
        .join(" ") || "Resident"
    : loading
      ? "Loading…"
      : "Resident not found";

  return (
    <>
      <PageHeader title={name} />
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-sm text-muted-foreground shadow-sm">
        Full profile — coming soon.
      </div>
    </>
  );
}