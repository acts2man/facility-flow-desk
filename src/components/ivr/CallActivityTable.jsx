import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { format } from 'date-fns';
import { Phone, ArrowRight } from 'lucide-react';

export default function CallActivityTable({ logs, isLoading, facilities }) {
  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex justify-center py-12">
          <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  if (logs.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-12 text-center">
          <Phone className="w-8 h-8 text-muted-foreground/40 mb-3" />
          <p className="text-sm font-medium text-muted-foreground">No call activity found</p>
          <p className="text-xs text-muted-foreground mt-1">Try adjusting your filters or date range</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Call Log ({logs.length})</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left font-semibold p-3 text-muted-foreground">Caller #</th>
                <th className="text-left font-semibold p-3 text-muted-foreground">Facility</th>
                <th className="text-left font-semibold p-3 text-muted-foreground">Selected Option</th>
                <th className="text-left font-semibold p-3 text-muted-foreground">Duration</th>
                <th className="text-left font-semibold p-3 text-muted-foreground">Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log, idx) => (
                <tr
                  key={log.id || idx}
                  className="border-b border-border hover:bg-muted/40 transition-colors"
                >
                  {/* Caller Number */}
                  <td className="p-3">
                    <code className="bg-muted/50 px-2 py-1 rounded font-mono text-foreground">
                      {log.caller_number || '—'}
                    </code>
                  </td>

                  {/* Facility */}
                  <td className="p-3">
                    <Badge variant="outline" className="text-xs">
                      {log.facility_name || '—'}
                    </Badge>
                  </td>

                  {/* Selected Option */}
                  <td className="p-3">
                    {log.selected_option ? (
                      <div className="flex items-center gap-1">
                        <Badge className="text-xs bg-primary/10 text-primary border border-primary/30">
                          {log.selected_option}
                        </Badge>
                        {log.target_number && (
                          <>
                            <ArrowRight className="w-3 h-3 text-muted-foreground" />
                            <code className="bg-muted/50 px-1.5 py-0.5 rounded font-mono text-muted-foreground">
                              {log.target_number}
                            </code>
                          </>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>

                  {/* Duration */}
                  <td className="p-3 text-muted-foreground">
                    {log.duration_seconds ? `${log.duration_seconds}s` : '—'}
                  </td>

                  {/* Timestamp */}
                  <td className="p-3 text-muted-foreground whitespace-nowrap">
                    {format(new Date(log.timestamp), 'MMM dd, yyyy HH:mm:ss')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}