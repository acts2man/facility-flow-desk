import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Play, Download, Trash2, Loader2, Mic } from "lucide-react";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";

function formatDuration(seconds) {
  if (!seconds) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export default function CallRecordingsSection({ facilityId }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [playingId, setPlayingId] = useState(null);

  const { data: recordings = [], isLoading } = useQuery({
    queryKey: ["call-recordings", facilityId],
    queryFn: () => base44.entities.CallRecording.filter(
      { facility_id: facilityId, status: "stored" },
      "-recorded_at",
      50
    ),
    enabled: !!facilityId,
  });

  const deleteMutation = useMutation({
    mutationFn: async (recordingId) => {
      await base44.entities.CallRecording.delete(recordingId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["call-recordings", facilityId] });
      toast({ title: "Recording deleted" });
    },
    onError: (err) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const handleDownload = (url, filename) => {
    if (!url) {
      toast({ title: "Error", description: "No download URL available", variant: "destructive" });
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <Mic className="w-4 h-4" />
            Call Recordings
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex justify-center py-4">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <Mic className="w-4 h-4" />
            Call Recordings
          </CardTitle>
          <Badge variant="outline">{recordings.length}</Badge>
        </div>
      </CardHeader>
      <CardContent>
        {recordings.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">
            No recordings yet. Calls will be recorded automatically.
          </p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {recordings.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between p-2.5 rounded-lg border hover:bg-muted/30 transition-colors"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-mono text-primary">
                    {rec.caller_number || "Unknown"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(parseISO(rec.recorded_at), "MMM d, yyyy HH:mm:ss")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Duration: {formatDuration(rec.duration_seconds)}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {rec.recording_url && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => setPlayingId(playingId === rec.id ? null : rec.id)}
                        title="Play recording"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() =>
                          handleDownload(
                            rec.recording_url,
                            `${rec.caller_number}-${format(parseISO(rec.recorded_at), "yyyy-MM-dd-HHmmss")}.mp3`
                          )
                        }
                        title="Download recording"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 text-destructive"
                    onClick={() => {
                      if (window.confirm("Delete this recording?")) {
                        deleteMutation.mutate(rec.id);
                      }
                    }}
                    disabled={deleteMutation.isPending}
                    title="Delete recording"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Audio player */}
        {playingId && recordings.find(r => r.id === playingId)?.recording_url && (
          <div className="mt-3 p-3 rounded-lg bg-muted/50 border">
            <audio
              controls
              autoPlay
              className="w-full h-8"
              src={recordings.find(r => r.id === playingId).recording_url}
              onEnded={() => setPlayingId(null)}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}