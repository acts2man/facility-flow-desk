import React from "react";
import { Card } from "@/components/ui/card";
import { ArrowUp, ArrowDown, RefreshCw, TrendingDown } from "lucide-react";

function SummaryCard({ label, amount, icon: Icon, variant = "default" }) {
  const variantStyles = {
    default: "bg-blue-50 text-blue-700 border-blue-200",
    payment: "bg-emerald-50 text-emerald-700 border-emerald-200",
    adjustment: "bg-amber-50 text-amber-700 border-amber-200",
    balance: "bg-purple-50 text-purple-700 border-purple-200",
  };

  return (
    <Card className={`border-2 p-4 ${variantStyles[variant]}`}>
      <div className="flex items-start justify-between mb-2">
        <p className="text-xs font-semibold uppercase tracking-wide opacity-75">{label}</p>
        {Icon && <Icon className="w-4 h-4" />}
      </div>
      <p className="text-xl font-bold">
        ${Math.abs(amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}
      </p>
    </Card>
  );
}

export default function StatementSummary({ openingBalance, totalCharges, totalPayments, totalAdjustments, endingBalance }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
      <SummaryCard
        label="Opening Balance"
        amount={openingBalance}
        icon={TrendingDown}
        variant="default"
      />
      <SummaryCard
        label="Total Charges"
        amount={totalCharges}
        icon={ArrowUp}
        variant="default"
      />
      <SummaryCard
        label="Total Payments"
        amount={totalPayments}
        icon={ArrowDown}
        variant="payment"
      />
      <SummaryCard
        label="Adjustments"
        amount={totalAdjustments}
        icon={RefreshCw}
        variant="adjustment"
      />
      <SummaryCard
        label="Ending Balance"
        amount={endingBalance}
        icon={TrendingDown}
        variant={endingBalance > 0 ? "balance" : "payment"}
      />
    </div>
  );
}