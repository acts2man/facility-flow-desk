import React, { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/use-toast';
import { GitBranch } from 'lucide-react';
import IvrFlowCanvas from './IvrFlowCanvas';
import IvrFlowNodeEditor from './IvrFlowNodeEditor';

export default function IvrFlowBuilder({ facility }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedOption, setSelectedOption] = useState(null);
  const containerRef = useRef(null);

  const { data: options = [], isLoading } = useQuery({
    queryKey: ['ivrOptions', facility.id],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilityIvrOptionsFunction', {
        facilityId: facility.id,
        isActive: false,
      });
      return (res.data.options || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    },
    enabled: !!facility?.id,
  });

  const updateOptionMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('updateIvrOptionFunction', data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivrOptions', facility.id] });
      setSelectedOption(null);
      toast({ title: 'IVR option updated' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleNodeClick = (option) => {
    setSelectedOption(option);
  };

  const handleSaveOption = (updatedOption) => {
    updateOptionMutation.mutate({
      optionId: updatedOption.id,
      ...updatedOption,
    });
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <GitBranch className="w-4 h-4" />
            Call Flow
          </CardTitle>
        </CardHeader>
        <CardContent className="flex justify-center py-8">
          <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <GitBranch className="w-4 h-4" />
            Call Flow ({options.length} option{options.length !== 1 ? 's' : ''})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div
            ref={containerRef}
            className="w-full bg-gradient-to-br from-muted/20 to-muted/40 rounded-lg border border-border p-6 overflow-x-auto min-h-[320px]"
          >
            <IvrFlowCanvas
              facility={facility}
              options={options}
              onNodeClick={handleNodeClick}
              containerRef={containerRef}
            />
          </div>
        </CardContent>
      </Card>

      {/* Node Editor Modal */}
      {selectedOption && (
        <IvrFlowNodeEditor
          option={selectedOption}
          onClose={() => setSelectedOption(null)}
          onSave={handleSaveOption}
          isSaving={updateOptionMutation.isPending}
        />
      )}
    </>
  );
}