import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CheckCircle2, AlertCircle, Link2 } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";

export default function ResidentPhotoMatcher() {
  const { toast } = useToast();
  const [supabasePhotos, setSupabasePhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [matches, setMatches] = useState({});
  const [linking, setLinking] = useState(false);
  const [results, setResults] = useState(null);

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => listAll("Resident", ""),
  });

  useEffect(() => {
    const fetchPhotos = async () => {
      setLoadingPhotos(true);
      try {
        const response = await base44.functions.invoke("listSupabasePhotos", {});
        setSupabasePhotos(response.data.photos);
      } catch (err) {
        toast({
          title: "Error",
          description: err.message,
          variant: "destructive",
        });
      }
      setLoadingPhotos(false);
    };

    fetchPhotos();
  }, [toast]);

  const handleMatchChange = (filename, residentId) => {
    setMatches({ ...matches, [filename]: residentId });
  };

  const handleLinkPhotos = async () => {
    const matchList = Object.entries(matches)
      .filter(([_, residentId]) => residentId)
      .map(([filename, residentId]) => ({
        filename,
        residentId,
      }));

    if (matchList.length === 0) {
      toast({
        title: "No matches",
        description: "Please select a resident for at least one photo",
        variant: "destructive",
      });
      return;
    }

    setLinking(true);
    try {
      const response = await base44.functions.invoke("linkPhotosToResidents", {
        matches: matchList,
      });
      setResults(response.data);
      toast({
        title: "Photos linked",
        description: `${response.data.updated.length} residents updated`,
      });
    } catch (err) {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    }
    setLinking(false);
  };

  return (
    <div className="max-w-4xl mx-auto py-6 space-y-6">
      <PageHeader
        title="Match Photos to Residents"
        description="Link manually uploaded photos from Supabase to resident records"
      />

      {loadingPhotos ? (
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm text-muted-foreground">Loading photos...</p>
          </CardContent>
        </Card>
      ) : supabasePhotos.length === 0 ? (
        <Alert>
          <AlertCircle className="w-4 h-4" />
          <AlertDescription>
            No photos found in the Resident Photos bucket.
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Found {supabasePhotos.length} Photos</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {supabasePhotos.map((photo) => (
                <div key={photo.name} className="flex items-end gap-4 p-4 border rounded-lg">
                  <div className="w-20 h-20 rounded bg-muted flex-shrink-0 overflow-hidden">
                    {photo.url && (
                      <img src={photo.url} alt={photo.name} className="w-full h-full object-cover" />
                    )}
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-medium text-foreground mb-3">{photo.name}</p>
                    <Select
                      value={matches[photo.name] || ""}
                      onValueChange={(val) => handleMatchChange(photo.name, val)}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select resident..." />
                      </SelectTrigger>
                      <SelectContent>
                        {residents.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.first_name} {r.last_name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Button onClick={handleLinkPhotos} disabled={linking} className="w-full" size="lg">
            <Link2 className="w-4 h-4 mr-2" />
            {linking ? "Linking..." : `Link ${Object.values(matches).filter(Boolean).length} Photo${Object.values(matches).filter(Boolean).length !== 1 ? "s" : ""}`}
          </Button>
        </>
      )}

      {results && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Results</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-green-50 rounded-lg p-4">
                <div className="text-2xl font-bold text-green-700">{results.updated.length}</div>
                <div className="text-sm text-green-600">Updated</div>
              </div>
              <div className="bg-red-50 rounded-lg p-4">
                <div className="text-2xl font-bold text-red-700">{results.errors.length}</div>
                <div className="text-sm text-red-600">Errors</div>
              </div>
            </div>

            {results.updated.map((r, i) => (
              <div key={i} className="flex items-start gap-3 p-3 bg-green-50 rounded border border-green-200">
                <CheckCircle2 className="w-4 h-4 text-green-600 mt-1 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-foreground">{r.residentName}</p>
                  <p className="text-xs text-muted-foreground">{r.filename}</p>
                </div>
              </div>
            ))}

            {results.errors.map((e, i) => (
              <Alert key={i} variant="destructive">
                <AlertCircle className="w-4 h-4" />
                <AlertDescription>{e.error}</AlertDescription>
              </Alert>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}