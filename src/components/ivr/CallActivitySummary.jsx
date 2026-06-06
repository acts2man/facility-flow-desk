import React, { useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { PhoneIncoming, Building2, TrendingUp } from 'lucide-react';
import { format, isToday } from 'date-fns';

export default function CallActivitySummary({ callLogs, dateRange }) {
  const stats = useMemo(() => {
    // Total calls in date range
    const totalCalls = callLogs.length;

    // Calls today
    const callsToday = callLogs.filter((log) =>
      isToday(new Date(log.timestamp))
    ).length;

    // Calls per facility
    const callsByFacility = {};
    callLogs.forEach((log) => {
      const facility = log.facility_name || 'Unknown';
      callsByFacility[facility] = (callsByFacility[facility] || 0) + 1;
    });

    // Most selected option
    const optionCounts = {};
    callLogs.forEach((log) => {
      if (log.selected_option) {
        optionCounts[log.selected_option] = (optionCounts[log.selected_option] || 0) + 1;
      }
    });
    const mostSelectedOption = Object.entries(optionCounts).sort(
      ([, a], [, b]) => b - a
    )[0] || ['—', 0];

    // Facility with most calls
    const topFacility = Object.entries(callsByFacility).sort(
      ([, a], [, b]) => b - a
    )[0] || ['—', 0];

    return {
      totalCalls,
      callsToday,
      mostSelectedOption: mostSelectedOption[0],
      mostSelectedCount: mostSelectedOption[1],
      topFacility: topFacility[0],
      topFacilityCount: topFacility[1],
    };
  }, [callLogs]);

  const summaryCards = [
    {
      title: 'Total Calls',
      value: stats.totalCalls.toString(),
      description: `${format(dateRange.from, 'MMM dd')} to ${format(dateRange.to, 'MMM dd')}`,
      icon: PhoneIncoming,
      color: 'bg-blue-50 border-blue-200',
      iconColor: 'text-blue-600',
    },
    {
      title: 'Calls Today',
      value: stats.callsToday.toString(),
      description: format(new Date(), 'EEEE, MMMM dd'),
      icon: PhoneIncoming,
      color: 'bg-emerald-50 border-emerald-200',
      iconColor: 'text-emerald-600',
    },
    {
      title: 'Top Facility',
      value: stats.topFacilityCount.toString(),
      description: stats.topFacility,
      icon: Building2,
      color: 'bg-purple-50 border-purple-200',
      iconColor: 'text-purple-600',
    },
    {
      title: 'Most Selected',
      value: stats.mostSelectedCount.toString(),
      description: `Option: ${stats.mostSelectedOption}`,
      icon: TrendingUp,
      color: 'bg-amber-50 border-amber-200',
      iconColor: 'text-amber-600',
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {summaryCards.map((card, idx) => {
        const Icon = card.icon;
        return (
          <Card key={idx} className={`border ${card.color}`}>
            <CardContent className="p-4">
              <div className="flex items-start justify-between">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-muted-foreground">{card.title}</p>
                  <p className="text-2xl font-bold text-foreground">{card.value}</p>
                  <p className="text-xs text-muted-foreground">{card.description}</p>
                </div>
                <Icon className={`w-5 h-5 ${card.iconColor}`} />
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}