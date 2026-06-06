import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Mic, Download, Trash2, Play, Search } from "lucide-react";
import { format, parseISO, isAfter, isBefore } from "date-fns";
import PageHeader from "@/components/PageHeader";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";

function formatDuration(seconds) {
  if (!seconds) return "—";
  const minutes = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${String(minutes).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
}

function AudioPlayerModal({ recording, facility, isOpen, onClose }) {
  if (!recording) return null;
  
  const handleDownload = async (url, filename) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
    } catch (error) {
      console.error("Download failed:", error);
    }
  };

  return (
    <>
      {isOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
          <Card className="w-full max-w-md" onClick={e => e.stopPropagation()}>
            <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-4">
              <CardTitle className="text-base">Call Recording</CardTitle>
              <button
                onClick={onClose}
                className="text-muted-foreground hover:text-foreground transition-colors text-lg"
              >
                ✕
              </button>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <p className="text-muted-foreground">From</p>
                  <p className="font-mono font-medium">{recording.from_number || recording.caller_number || "—"}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">To</p>
                  <p className="font-mono font-medium">{recording.to_number || recording.receiving_number || "—"}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Date & Time</p>
                  <p className="font-medium">{format(parseISO(recording.recorded_at), "MMM d, yyyy h:mm a")}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Duration</p>
                  <p className="font-medium">{formatDuration(recording.duration_seconds)}</p>
                </div>
              </div>
              <audio
                controls
                className="w-full"
                src={recording.recording_url}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={onClose}
                >
                  Close
                </Button>
                <Button
                  size="sm"
                  className="flex-1"
                  onClick={() => handleDownload(
                    recording.recording_url,
                    `${recording.from_number || "call"}-${format(parseISO(recording.recorded_at), "yyyy-MM-dd-HHmmss")}.mp3`
                  )}
                >
                  <Download className="w-3.5 h-3.5 mr-1" />
                  Download MP3
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

export default function CallRecordingsDashboard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("stored");
  const [searchQuery, setSearchQuery] = useState("");
  const [playingId, setPlayingId] = useState(null);

  const { data: recordings = [], isLoading: recordingsLoading } = useQuery({
    queryKey: ["all-call-recordings"],
    queryFn: () => base44.entities.CallRecording.list("-recorded_at", 500),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const facilityMap = useMemo(
    () => Object.fromEntries(facilities.map(f => [f.id, f])),
    [facilities]
  );

  const filteredRecordings = useMemo(() => {
    let result = recordings;

    if (facilityFilter !== "all") {
      result = result.filter(r => r.facility_id === facilityFilter);
    }

    if (statusFilter !== "all") {
      result = result.filter(r => r.status === statusFilter);
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(r =>
        (r.from_number || r.caller_number)?.toLowerCase().includes(q) ||
        (r.to_number || r.receiving_number)?.toLowerCase().includes(q) ||
        r.call_control_id?.toLowerCase().includes(q)
      );
    }

    return result;
  }, [recordings, facilityFilter, statusFilter, searchQuery]);

  const handleDownload = async (url, filename) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
    } catch (error) {
      console.error("Download failed:", error);
    }
  };

  const deleteMutation = useMutation({
    mutationFn: async (recordingId) => {
      await base44.entities.CallRecording.delete(recordingId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["all-call-recordings"] });
      toast({ title: "Recording deleted" });
    },
    onError: (err) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });



  const statsData = useMemo(() => {
    const total = filteredRecordings.length;
    const stored = filteredRecordings.filter(r => r.status === "stored").length;
    const totalDuration = filteredRecordings.reduce((sum, r) => sum + (r.duration_seconds || 0), 0);

    return { total, stored, totalDuration };
  }, [filteredRecordings]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Call Recordings"
        description="View and manage all IVR call recordings"
      />

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3">
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Total Recordings</p>
            <p className="text-2xl font-bold mt-1">{statsData.total}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Available</p>
            <p className="text-2xl font-bold mt-1 text-emerald-600">{statsData.stored}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-xs text-muted-foreground">Total Duration</p>
            <p className="text-lg font-bold mt-1">{formatDuration(statsData.totalDuration)}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-3 items-end">
            <div className="flex-1 min-w-48">
              <label className="text-xs font-medium mb-1.5 block">Search</label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Caller number, call ID..."
                  className="pl-8"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium mb-1.5 block">Facility</label>
              <Select value={facilityFilter} onValueChange={setFacilityFilter}>
                <SelectTrigger className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Facilities</SelectItem>
                  {facilities.map(f => (
                    <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium mb-1.5 block">Status</label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="processing">Processing</SelectItem>
                  <SelectItem value="stored">Stored</SelectItem>
                  <SelectItem value="deleted">Deleted</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Recordings Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Mic className="w-4 h-4" />
            Recordings ({filteredRecordings.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {recordingsLoading ? (
            <div className="text-center py-8 text-muted-foreground">Loading...</div>
          ) : filteredRecordings.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">No recordings found</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 px-3 font-semibold text-xs">Date</th>
                    <th className="text-left py-2 px-3 font-semibold text-xs">To</th>
                    <th className="text-left py-2 px-3 font-semibold text-xs">From</th>
                    <th className="text-left py-2 px-3 font-semibold text-xs">Duration</th>
                    <th className="text-center py-2 px-3 font-semibold text-xs">MP3</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRecordings.map(rec => (
                    <tr key={rec.id} className="border-b hover:bg-muted/30 transition-colors">
                      <td className="py-2.5 px-3 text-xs">
                        {format(parseISO(rec.recorded_at), "MMM d, yyyy h:mm a")}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs">{rec.to_number || rec.receiving_number || "—"}</td>
                      <td className="py-2.5 px-3 font-mono text-xs">{rec.from_number || rec.caller_number || "—"}</td>
                      <td className="py-2.5 px-3 text-xs">{formatDuration(rec.duration_seconds)}</td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {rec.recording_url && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7"
                              onClick={() => setPlayingId(rec.id)}
                            >
                              <Play className="w-3.5 h-3.5" />
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => {
                              if (window.confirm("Delete this recording?")) {
                                deleteMutation.mutate(rec.id);
                              }
                            }}
                            disabled={deleteMutation.isPending}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <AudioPlayerModal
            recording={filteredRecordings.find(r => r.id === playingId)}
            facility={facilityMap[filteredRecordings.find(r => r.id === playingId)?.facility_id]}
            isOpen={!!playingId}
            onClose={() => setPlayingId(null)}
          />
        </CardContent>
      </Card>
    </div>
  );
}