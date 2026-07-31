import React from "react";
import { Badge } from "@/components/ui/badge";
import { statusConfig, priorityConfig } from "./supportConstants";

export function StatusBadge({ status, label, className = "" }) {
  const cfg = statusConfig(status);
  return (
    <Badge variant="outline" className={`${cfg.className} ${className}`.trim()}>
      {label || cfg.label}
    </Badge>
  );
}

export function PriorityBadge({ priority, className = "" }) {
  const cfg = priorityConfig(priority);
  return (
    <Badge variant="outline" className={`${cfg.className} ${className}`.trim()}>
      {cfg.label}
    </Badge>
  );
}
