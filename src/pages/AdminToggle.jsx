import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Shield, Loader2 } from "lucide-react";

export default function AdminToggle() {
  const [users, setUsers] = useState([]);
  const [savingId, setSavingId] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadUsers = async () => {
      try {
        const data = await base44.entities.User?.list("-created_date", 200) || [];
        setUsers(data);
      } catch (error) {
        console.error("Error loading users:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadUsers();
  }, []);

  const handleToggleAdmin = async (userId, currentAdminStatus) => {
    setSavingId(userId);
    try {
      const newAdminStatus = !currentAdminStatus;
      await base44.entities.User?.update(userId, { is_admin: newAdminStatus });
      setUsers(users.map(u => u.id === userId ? { ...u, is_admin: newAdminStatus } : u));
      setFeedback(`✓ Admin status updated`);
      setTimeout(() => setFeedback(""), 3000);
    } catch (error) {
      console.error("Error toggling admin:", error);
      setFeedback("Error updating admin status");
    } finally {
      setSavingId(null);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Admin Toggle (Development Tool)"
        description="Grant or revoke admin privileges"
      />

      <Alert className="mb-6 border-amber-200 bg-amber-50">
        <AlertTriangle className="w-4 h-4 text-amber-700" />
        <AlertDescription className="text-amber-800">
          This page allows you to grant/revoke admin privileges. In production, this should be restricted or removed.
        </AlertDescription>
      </Alert>

      {feedback && (
        <Alert className={`mb-6 ${feedback.includes("✓") ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
          <AlertDescription className={feedback.includes("✓") ? "text-green-800" : "text-red-800"}>
            {feedback}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Users</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {users.map(user => (
              <div key={user.id} className="flex items-center justify-between border rounded-lg p-4 max-md:flex-col max-md:items-stretch max-md:gap-3">
                <div className="min-w-0 break-words">
                  <p className="font-medium text-foreground">{user.full_name}</p>
                  <p className="text-sm text-muted-foreground">{user.email}</p>
                </div>
                <div className="flex items-center gap-3">
                  {user.is_admin && <Shield className="w-4 h-4 text-blue-600" />}
                  <Button
                    onClick={() => handleToggleAdmin(user.id, user.is_admin)}
                    disabled={savingId === user.id}
                    variant={user.is_admin ? "destructive" : "default"}
                    size="sm"
                    className="gap-2"
                  >
                    {savingId === user.id && <Loader2 className="w-4 h-4 animate-spin" />}
                    {user.is_admin ? "Revoke Admin" : "Grant Admin"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </>
  );
}