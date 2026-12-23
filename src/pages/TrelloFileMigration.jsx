import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { AlertTriangle, CheckCircle2, Clock, FileText, Download, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import PageHeader from '@/components/PageHeader';
import StorageLink from '@/components/ui/StorageLink';

const ENTITY_TYPES = ['ComplianceTask', 'Resident', 'Staff', 'Activity', 'IncidentReport'];

function StatusBadge({ status }) {
  const styles = {
    completed: 'bg-green-100 text-green-700',
    failed: 'bg-red-100 text-red-700',
    pending: 'bg-gray-100 text-gray-700',
    downloading: 'bg-blue-100 text-blue-700',
    uploading: 'bg-purple-100 text-purple-700',
  };
  const icons = {
    completed: <CheckCircle2 className="w-3 h-3" />,
    failed: <AlertTriangle className="w-3 h-3" />,
    pending: <Clock className="w-3 h-3" />,
    downloading: <Download className="w-3 h-3" />,
    uploading: <RefreshCw className="w-3 h-3 animate-spin" />,
  };
  return (
    <Badge className={`${styles[status]} gap-1 text-xs`}>
      {icons[status]}
      {status}
    </Badge>
  );
}

function AttachmentRow({ attachment }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{attachment.file_name}</p>
        <p className="text-xs text-muted-foreground mt-1">
          {attachment.record_type} • {attachment.file_size ? `${Math.round(attachment.file_size / 1024)}KB` : 'pending'}
        </p>
        {attachment.error_message && <p className="text-xs text-red-600 mt-1">{attachment.error_message}</p>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <StatusBadge status={attachment.status} />
        {attachment.status === 'completed' && (
          <StorageLink value={attachment.file_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline text-xs">
            View
          </StorageLink>
        )}
      </div>
    </div>
  );
}

function AttachmentList({ recordType, recordId, record }) {
  // Extract attachments directly from the record
  const attachments = (record?.attachments || []).map((url, idx) => ({
    id: `${recordId}-${idx}`,
    file_name: url.split('/').pop() || 'Attachment',
    file_url: url,
    record_type: recordType,
    file_size: null,
    status: 'pending',
    error_message: null,
  }));

  if (!recordId) {
    return <div className="text-sm text-muted-foreground py-4">Select a record to view attachments</div>;
  }

  if (attachments.length === 0) {
    return <div className="text-sm text-muted-foreground py-4">No attachments found in this record</div>;
  }

  return (
    <div>
      <div className="bg-muted p-3 rounded-lg mb-4 text-sm">
        <p className="font-medium text-foreground">{attachments.length} Trello attachment{attachments.length !== 1 ? 's' : ''}</p>
        <p className="text-xs text-muted-foreground mt-1">Click "Migrate" to download from Trello and upload to Supabase</p>
      </div>
      <div className="space-y-2 max-h-96 overflow-y-auto">
        {attachments.map(a => (
          <AttachmentRow key={a.id} attachment={a} />
        ))}
      </div>
    </div>
  );
}

export default function TrelloFileMigration() {
  const qc = useQueryClient();
  const [selectedEntity, setSelectedEntity] = useState('ComplianceTask');
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [selectedRecords, setSelectedRecords] = useState(new Set());

  const { data: records = [], isLoading: loadingRecords } = useQuery({
    queryKey: ['records-for-migration', selectedEntity],
    queryFn: () => base44.entities[selectedEntity].list('', 100),
  });

  // Find the selected record object
  const selectedRecordData = selectedRecord ? records.find(r => r.id === selectedRecord) : null;

  const migrationMutation = useMutation({
    mutationFn: async (payload) => {
      const res = await base44.functions.invoke('migrateTrelloFiles', payload);
      if (!res.data?.success) throw new Error(res.data?.error || 'Migration failed');
      return res.data;
    },
    onSuccess: (data) => {
      if (data.filesProcessed === 0) {
        alert(`No Trello files found to migrate in ${data.recordType || 'selected record(s)'}`);
      } else {
        alert(`Migration complete: ${data.filesProcessed} files processed from ${data.recordsProcessed || 1} record(s)`);
      }
      qc.invalidateQueries({ queryKey: ['attachments'] });
      setSelectedRecords(new Set());
    },
    onError: (error) => {
      alert(`Migration error: ${error.message}`);
    },
  });

  const handleMigrateRecord = async (recordId) => {
    migrationMutation.mutate({ recordType: selectedEntity, recordId });
  };

  const handleMigrateSelected = async () => {
    const recordIds = Array.from(selectedRecords);
    for (const recordId of recordIds) {
      await new Promise(resolve => {
        migrationMutation.mutate(
          { recordType: selectedEntity, recordId },
          { onSuccess: resolve, onError: resolve }
        );
      });
    }
  };

  const handleMigrateAll = async () => {
    migrationMutation.mutate({ recordType: selectedEntity });
  };

  const toggleSelectRecord = (recordId) => {
    const newSelected = new Set(selectedRecords);
    if (newSelected.has(recordId)) {
      newSelected.delete(recordId);
    } else {
      newSelected.add(recordId);
    }
    setSelectedRecords(newSelected);
    setSelectedRecord(recordId);
  };

  const toggleSelectAll = () => {
    if (selectedRecords.size === records.length) {
      setSelectedRecords(new Set());
    } else {
      setSelectedRecords(new Set(records.map(r => r.id)));
    }
  };

  return (
    <div>
      <PageHeader
        title="Trello File Migration"
        description="Download files from Trello and migrate them to Supabase Storage"
      />

      <div className="grid grid-cols-3 gap-4 mb-6">
        {[
          { icon: FileText, label: 'Files to Migrate', color: 'text-blue-600' },
          { icon: CheckCircle2, label: 'Successfully Migrated', color: 'text-green-600' },
          { icon: AlertTriangle, label: 'Migration Errors', color: 'text-red-600' },
        ].map(s => (
          <Card key={s.label}>
            <CardContent className="p-4 text-center">
              <s.icon className={`w-6 h-6 ${s.color} mx-auto mb-2`} />
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-4 max-md:grid-cols-1">
        {/* Entity Selector */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Entity Type</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {ENTITY_TYPES.map(et => (
              <button
                key={et}
                onClick={() => {
                  setSelectedEntity(et);
                  setSelectedRecord(null);
                }}
                className={`w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${
                  selectedEntity === et
                    ? 'bg-primary text-primary-foreground'
                    : 'hover:bg-muted text-foreground'
                }`}
              >
                {et}
              </button>
            ))}
          </CardContent>
        </Card>

        {/* Records List */}
        <Card>
          <CardHeader className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Records</CardTitle>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleMigrateSelected}
                  disabled={migrationMutation.isPending || selectedRecords.size === 0}
                >
                  Migrate Selected ({selectedRecords.size})
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleMigrateAll}
                  disabled={migrationMutation.isPending}
                >
                  Migrate All
                </Button>
              </div>
            </div>
            <label className="flex items-center gap-2 px-2 py-1.5 text-xs hover:bg-muted rounded cursor-pointer">
              <input
                type="checkbox"
                checked={selectedRecords.size > 0 && selectedRecords.size === records.length}
                onChange={toggleSelectAll}
                className="rounded"
              />
              <span className="font-medium">Select All ({records.length})</span>
            </label>
          </CardHeader>
          <CardContent>
            {loadingRecords ? (
              <div className="text-sm text-muted-foreground">Loading records...</div>
            ) : (
              <div className="space-y-1 max-h-96 overflow-y-auto">
                {records.map(r => {
                  const label = r.name || r.title || r.first_name || r.id;
                  const isSelected = selectedRecords.has(r.id);
                  return (
                    <div
                      key={r.id}
                      className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs transition-colors hover:bg-muted ${
                        selectedRecord === r.id ? 'bg-accent' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectRecord(r.id)}
                        className="rounded"
                      />
                      <button
                        onClick={() => setSelectedRecord(r.id)}
                        className="flex-1 text-left truncate text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {label}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Attachments & Migration */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-sm">Attachments</CardTitle>
            {selectedRecord && (
              <Button
                size="sm"
                onClick={() => handleMigrateRecord(selectedRecord)}
                disabled={migrationMutation.isPending}
              >
                {migrationMutation.isPending ? 'Migrating...' : 'Migrate'}
              </Button>
            )}
          </CardHeader>
          <CardContent>
            <AttachmentList recordType={selectedEntity} recordId={selectedRecord} record={selectedRecordData} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}