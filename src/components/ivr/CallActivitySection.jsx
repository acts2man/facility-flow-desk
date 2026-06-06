import React, { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import PageHeader from '@/components/PageHeader';
import CallActivitySummary from './CallActivitySummary';
import CallActivityTable from './CallActivityTable';
import CallActivityFilters from './CallActivityFilters';
import { Download, Phone } from 'lucide-react';
import { format } from 'date-fns';

export default function CallActivitySection() {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFacility, setSelectedFacility] = useState('all');
  const [dateRange, setDateRange] = useState({
    from: new Date(new Date().setDate(new Date().getDate() - 7)),
    to: new Date(),
  });

  // Fetch call logs
  const { data: callLogs = [], isLoading, error } = useQuery({
    queryKey: ['callLogs', dateRange],
    queryFn: async () => {
      try {
        const res = await base44.functions.invoke('getCallLogsFunction', {
          fromDate: dateRange.from.toISOString(),
          toDate: dateRange.to.toISOString(),
        });
        return res.data.callLogs || [];
      } catch (err) {
        console.error('Failed to fetch call logs:', err);
        return [];
      }
    },
  });

  // Fetch facilities for filter dropdown
  const { data: facilities = [] } = useQuery({
    queryKey: ['facilities-for-filter'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilitiesFunction', { isActive: false });
      return res.data.facilities || [];
    },
  });

  // Filter and search logic
  const filteredLogs = useMemo(() => {
    return callLogs.filter((log) => {
      const facilityMatch = selectedFacility === 'all' || log.facility_id === selectedFacility;
      const searchMatch =
        log.caller_number?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        log.facility_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        log.selected_option?.toLowerCase().includes(searchTerm.toLowerCase());
      return facilityMatch && searchMatch;
    });
  }, [callLogs, selectedFacility, searchTerm]);

  // Export to CSV
  const handleExportCSV = () => {
    if (filteredLogs.length === 0) {
      alert('No data to export');
      return;
    }

    const headers = ['Caller Number', 'Facility', 'Selected Option', 'Timestamp', 'Duration (sec)'];
    const rows = filteredLogs.map((log) => [
      log.caller_number || '—',
      log.facility_name || '—',
      log.selected_option || '—',
      format(new Date(log.timestamp), 'MMM dd, yyyy HH:mm:ss'),
      log.duration_seconds || '—',
    ]);

    const csv = [
      headers.join(','),
      ...rows.map((row) => row.map((cell) => `"${cell}"`).join(',')),
    ].join('\n');

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `call-activity-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (error) {
    return (
      <div className="p-6 text-center">
        <p className="text-sm text-red-600">Failed to load call activity data</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title="Call Activity"
        description="Monitor incoming calls and user interactions"
      >
        <Button
          size="sm"
          variant="outline"
          onClick={handleExportCSV}
          className="gap-1 h-8"
          disabled={filteredLogs.length === 0}
        >
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </Button>
      </PageHeader>

      {/* Summary Cards */}
      <CallActivitySummary callLogs={filteredLogs} dateRange={dateRange} />

      {/* Filters & Search */}
      <Card className="p-4">
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input
              placeholder="Search by caller number, facility, or option..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="flex-1 h-8 text-xs"
            />
          </div>

          <CallActivityFilters
            selectedFacility={selectedFacility}
            onFacilityChange={setSelectedFacility}
            facilities={facilities}
            dateRange={dateRange}
            onDateRangeChange={setDateRange}
          />
        </div>
      </Card>

      {/* Table */}
      <CallActivityTable
        logs={filteredLogs}
        isLoading={isLoading}
        facilities={facilities}
      />
    </div>
  );
}