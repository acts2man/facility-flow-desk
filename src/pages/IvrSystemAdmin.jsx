import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import PageHeader from '@/components/PageHeader';
import IvrFacilityList from '@/components/ivr/IvrFacilityList';
import IvrDetailPanel from '@/components/ivr/IvrDetailPanel';
import AddFacilityWizard from '@/components/ivr/AddFacilityWizard';
import { Plus, RefreshCw, Download } from 'lucide-react';
import { downloadIvrGuide } from '@/lib/ivrGuideContent';

export default function IvrSystemAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedFacility, setSelectedFacility] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterActive, setFilterActive] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);

  const { data: facilities = [], isLoading, refetch } = useQuery({
    queryKey: ['ivr-facilities'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilitiesFunction', { isActive: false });
      return res.data.facilities || [];
    },
  });

  const handleSelectFacility = (facility) => {
    setSelectedFacility(facility);
  };

  return (
    <div className="h-full flex flex-col gap-4">
      {/* Page Header */}
      <PageHeader
        title="IVR System"
        description="Manage facility phone routing, menus, and call flows"
      >
        <Button
          size="sm"
          variant="outline"
          className="gap-1 h-8"
          onClick={downloadIvrGuide}
        >
          <Download className="w-3.5 h-3.5" />
          Download Setup Guide
        </Button>
        <Button size="sm" variant="outline" onClick={() => refetch()} className="gap-1 h-8">
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </Button>
        <Button
          size="sm"
          className="gap-1 h-8"
          onClick={() => setWizardOpen(true)}
        >
          <Plus className="w-3.5 h-3.5" />
          Add Facility
        </Button>
      </PageHeader>

      {/* Two-Panel Layout */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-4 min-h-0">
        {/* Left Panel: Facility List */}
        <div className="lg:col-span-1">
          <IvrFacilityList
            facilities={facilities}
            selectedId={selectedFacility?.id}
            onSelect={handleSelectFacility}
            onAdd={() => setWizardOpen(true)}
            loading={isLoading}
            searchTerm={searchTerm}
            onSearchChange={setSearchTerm}
            filterActive={filterActive}
            onFilterChange={setFilterActive}
          />
        </div>

        {/* Right Panel: Detail View */}
        <div className="lg:col-span-2">
          <IvrDetailPanel facility={selectedFacility} onRefresh={() => refetch()} />
        </div>
      </div>

      {/* Add Facility Wizard */}
      <AddFacilityWizard open={wizardOpen} onOpenChange={setWizardOpen} />
    </div>
  );
}