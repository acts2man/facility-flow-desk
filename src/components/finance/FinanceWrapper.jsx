import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { LLCProvider } from "./LLCContext";
import { Building2 } from "lucide-react";

export default function FinanceWrapper({ children }) {
  const { data: llcs = [], isLoading } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (llcs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <Building2 className="w-10 h-10 text-muted-foreground/40 mb-3" />
        <p className="text-sm font-medium text-muted-foreground">No LLCs configured</p>
        <p className="text-xs text-muted-foreground/70 mt-1">Add LLCs in the Facilities section first.</p>
      </div>
    );
  }

  return <LLCProvider llcs={llcs}>{children}</LLCProvider>;
}