import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle
} from "@/components/ui/dialog";
import { Calendar, AlertCircle, CheckCircle, XCircle } from "lucide-react";
import { differenceInDays, parseISO } from "date-fns";

const leaveTypes = ['vacation', 'sick', 'personal', 'bereavement', 'maternity', 'paternity', 'other'];
const typeColors = {
  vacation: 'bg-blue-100 text-blue-800',
  sick: 'bg-red-100 text-red-800',
  personal: 'bg-purple-100 text-purple-800',
  bereavement: 'bg-gray-100 text-gray-800',
  maternity: 'bg-pink-100 text-pink-800',
  paternity: 'bg-indigo-100 text-indigo-800',
  other: 'bg-slate-100 text-slate-800'
};
const statusColors = {
  pending: 'bg-yellow-100 text-yellow-800 border-yellow-200',
  approved: 'bg-green-100 text-green-800 border-green-200',
  denied: 'bg-red-100 text-red-800 border-red-200',
  cancelled: 'bg-gray-100 text-gray-800 border-gray-200'
};
const statusIcons = {
  pending: AlertCircle,
  approved: CheckCircle,
  denied: XCircle,
  cancelled: XCircle
};

export default function TimeOff() {
  const [user, setUser] = useState(null);
  const [requests, setRequests] = useState([]);
  const [showDialog, setShowDialog] = useState(false);
  const [newRequest, setNewRequest] = useState({
    type: "vacation",
    start_date: "",
    end_date: "",
    reason: ""
  });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const currentUser = await base44.auth.me();
        setUser(currentUser);
        const data = await base44.entities.TimeOffRequest.filter(
          { employee_email: currentUser.email },
          '-created_date',
          50
        );
        setRequests(data || []);
      } catch (error) {
        console.error("Error loading time off data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const handleSubmit = async () => {
    if (!newRequest.type || !newRequest.start_date || !newRequest.end_date || !newRequest.reason) {
      alert("All fields are required");
      return;
    }
    try {
      const totalDays = differenceInDays(parseISO(newRequest.end_date), parseISO(newRequest.start_date)) + 1;
      await base44.entities.TimeOffRequest.create({
        ...newRequest,
        employee_name: user.full_name,
        employee_email: user.email,
        total_days: totalDays,
        department: user.department || "Unknown",
        manager_email: user.manager_email || "manager@company.com",
        status: "pending"
      });
      setNewRequest({ type: "vacation", start_date: "", end_date: "", reason: "" });
      setShowDialog(false);
      const data = await base44.entities.TimeOffRequest.filter(
        { employee_email: user.email },
        '-created_date',
        50
      );
      setRequests(data || []);
    } catch (error) {
      console.error("Error creating request:", error);
    }
  };

  return (
    <>
      <PageHeader
        title="Time Off Requests"
        description="Manage your vacation and leave requests"
      >
        <Button onClick={() => setShowDialog(true)} className="bg-primary">
          Request Time Off
        </Button>
      </PageHeader>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : requests.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64">
          <Calendar className="w-12 h-12 text-muted-foreground/40 mb-3" />
          <p className="text-lg font-semibold text-foreground">No Time Off Requests</p>
          <Button variant="outline" onClick={() => setShowDialog(true)} className="mt-4">
            Create Your First Request
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {requests.map(request => {
            const StatusIcon = statusIcons[request.status] || AlertCircle;
            return (
              <Card key={request.id} className="hover:shadow-lg transition-shadow">
                <CardContent className="pt-6">
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <Badge className={typeColors[request.type] + " text-xs"}>
                      {request.type.replace(/_/g, ' ').toUpperCase()}
                    </Badge>
                    <Badge className={statusColors[request.status] + " text-xs flex items-center gap-1"}>
                      <StatusIcon className="w-3 h-3" />
                      {request.status}
                    </Badge>
                  </div>

                  <h3 className="text-lg font-semibold mb-3 text-foreground">
                    {request.start_date} - {request.end_date}, {new Date(request.start_date).getFullYear()}
                  </h3>

                  <div className="space-y-2 text-sm mb-4">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-muted-foreground" />
                      <span>{request.total_days} days</span>
                    </div>
                    <p className="text-muted-foreground line-clamp-2">{request.reason}</p>
                  </div>

                  {request.manager_notes && (
                    <div className="bg-slate-50 p-3 rounded-lg mb-3 text-sm">
                      <p className="font-medium text-slate-700 mb-1">Manager Notes</p>
                      <p className="text-slate-600">{request.manager_notes}</p>
                    </div>
                  )}

                  <div className="text-xs text-muted-foreground space-y-1">
                    <p>Submitted: {new Date(request.created_date).toLocaleDateString()}</p>
                    {request.approval_date && (
                      <p>Decision: {new Date(request.approval_date).toLocaleDateString()}</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Request Time Off</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium">Type of Leave</label>
              <Select value={newRequest.type} onValueChange={(value) => setNewRequest({ ...newRequest, type: value })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {leaveTypes.map(type => (
                    <SelectItem key={type} value={type}>
                      {type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Start Date</label>
                <Input
                  type="date"
                  value={newRequest.start_date}
                  onChange={(e) => setNewRequest({ ...newRequest, start_date: e.target.value })}
                />
              </div>
              <div>
                <label className="text-sm font-medium">End Date</label>
                <Input
                  type="date"
                  value={newRequest.end_date}
                  onChange={(e) => setNewRequest({ ...newRequest, end_date: e.target.value })}
                />
              </div>
            </div>

            {newRequest.start_date && newRequest.end_date && (
              <div className="bg-blue-50 p-3 rounded-lg">
                <p className="text-sm font-medium text-blue-900">
                  Total Days: {differenceInDays(parseISO(newRequest.end_date), parseISO(newRequest.start_date)) + 1}
                </p>
              </div>
            )}

            <div>
              <label className="text-sm font-medium">Reason</label>
              <Textarea
                placeholder="Why are you requesting time off?"
                value={newRequest.reason}
                onChange={(e) => setNewRequest({ ...newRequest, reason: e.target.value })}
                rows={3}
              />
            </div>

            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setShowDialog(false)}>
                Cancel
              </Button>
              <Button onClick={handleSubmit} className="bg-primary">
                Submit Request
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}