import React, { useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { canAccessPayroll, canAccess } from "@/lib/permissions";
import { provisionVendorFromStaff } from "@/lib/provisionVendorFromStaff";
import { STAFF_ROLE_COLORS, normalizeStaffRole, staffRoleLabel } from "@/lib/staffRoles";
import { useToast } from "@/components/ui/use-toast";
import { ArrowLeft, Clock, Camera, Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateOnly, formatDateTimePT, formatHHMM } from "@/lib/timezone";
import StaffFormDialog from "@/components/workforce/StaffFormDialog";
import ClockInOutButton from "@/components/workforce/ClockInOutButton";
import ShiftFormDialog from "@/components/workforce/ShiftFormDialog";
import StaffDocumentsTab from "@/components/workforce/StaffDocumentsTab";

const SHIFT_COLORS = {
  scheduled: "bg-blue-100 text-blue-700",
  completed: "bg-emerald-100 text-emerald-700",
  missed:    "bg-red-100 text-red-600",
};

export default function StaffDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const showPayroll = canAccessPayroll(functionalRole);
  const canManageVendors = canAccess(functionalRole, user?.role, "/vendors");
  const [editOpen, setEditOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [creatingVendor, setCreatingVendor] = useState(false);
  const [existingVendor, setExistingVendor] = useState(null);
  const photoInputRef = useRef();

  const { data: staff, isLoading } = useQuery({
    queryKey: ["staff", id],
    queryFn: () => base44.entities.Staff.filter({ id }).then(r => r[0]),
    enabled: !!id,
  });

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: shifts = [] } = useQuery({
    queryKey: ["shifts", id],
    queryFn: () => base44.entities.Shift.filter({ staff_id: id }),
    enabled: !!id,
  });
  const { data: timeLogs = [] } = useQuery({
    queryKey: ["timelogs", id],
    queryFn: () => base44.entities.TimeLog.filter({ staff_id: id }),
    enabled: !!id,
  });
  const { data: roleAssignments = [] } = useQuery({
    queryKey: ["staff-role-assignments", id],
    queryFn: () => base44.entities.StaffRoleAssignment.filter({ staff_id: id }),
    enabled: !!id,
  });

  const facility = facilities.find(f => f.id === staff?.assigned_facility_id);

  // Check whether a Vendor record already exists for this staff member.
  React.useEffect(() => {
    let cancelled = false;
    if (!staff?.id || !canManageVendors) { setExistingVendor(null); return; }
    (async () => {
      try {
        const found = await base44.entities.Vendor?.filter({ staff_id: staff.id }, "", 1) ?? [];
        if (!cancelled) setExistingVendor(found[0] || null);
      } catch (err) {
        if (!cancelled) setExistingVendor(null);
      }
    })();
    return () => { cancelled = true; };
  }, [staff?.id, canManageVendors]);

  const handleCreateVendorFromStaff = async () => {
    if (!staff) return;
    setCreatingVendor(true);
    try {
      const { vendor, created } = await provisionVendorFromStaff(staff);
      setExistingVendor(vendor);
      toast({ title: created ? "Vendor created" : "Vendor already linked" });
    } catch (err) {
      toast({ title: "Create failed", description: err.message, variant: "destructive" });
    } finally {
      setCreatingVendor(false);
    }
  };

  async function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    if (!file || !staff) return;
    setUploadingPhoto(true);
    try {
      const reader = new FileReader();
      reader.onload = async (ev) => {
        const slug = (staff.full_name || `${staff.first_name} ${staff.last_name}`)
          .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        await base44.functions.invoke("uploadStaffPhoto", {
          staffId: staff.id,
          staffSlug: slug,
          fileBase64: ev.target.result,
          fileName: file.name,
          fileType: file.type,
        });
        qc.invalidateQueries(["staff", id]);
        qc.invalidateQueries(["all-staff"]);
        setUploadingPhoto(false);
      };
      reader.readAsDataURL(file);
    } catch {
      setUploadingPhoto(false);
    }
    e.target.value = "";
  }
  const recentShifts = [...shifts].sort((a, b) => b.shift_date.localeCompare(a.shift_date)).slice(0, 10);
  const recentLogs = [...timeLogs].sort((a, b) => new Date(b.clock_in_time) - new Date(a.clock_in_time)).slice(0, 10);

  const hoursWorked = (log) => {
    if (!log.clock_out_time) return "—";
    const diff = (new Date(log.clock_out_time) - new Date(log.clock_in_time)) / 3600000;
    return `${diff.toFixed(1)}h`;
  };

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (!staff) return <div className="text-center py-16 text-muted-foreground">Staff member not found.</div>;

  return (
    <div>
      <Link to="/staff" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back to Staff
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          {/* Profile Photo */}
          <div className="relative group shrink-0">
            {staff.profile_image_url ? (
              <img
                src={staff.profile_image_url}
                alt={staff.full_name}
                className="w-16 h-16 rounded-full object-cover border-2 border-border"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center text-xl font-bold text-muted-foreground border-2 border-border">
                {(staff.full_name || staff.first_name || "?")?.[0]?.toUpperCase()}
              </div>
            )}
            <button
              onClick={() => photoInputRef.current?.click()}
              className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            >
              {uploadingPhoto
                ? <Loader2 className="w-5 h-5 text-white animate-spin" />
                : <Camera className="w-5 h-5 text-white" />}
            </button>
            <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
          </div>

          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-semibold text-foreground">{staff.first_name} {staff.last_name}</h1>
              <Badge variant="outline" className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(staff.role)] || ""}`}>{staffRoleLabel(staff.role)}</Badge>
              <Badge variant="outline" className={staff.status === "active" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}>{staff.status}</Badge>
            </div>
            {facility && <p className="text-sm text-muted-foreground mt-1">{facility.name}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ClockInOutButton staffId={staff.id} facilityId={staff.assigned_facility_id} />
          <Button variant="outline" size="sm" onClick={() => setShiftOpen(true)}>+ Shift</Button>
          {canManageVendors && (
            existingVendor ? (
              <Button variant="outline" size="sm" onClick={() => navigate("/vendors")} className="gap-1.5">
                <UserPlus className="w-3.5 h-3.5" /> View Vendor
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={handleCreateVendorFromStaff} disabled={creatingVendor} className="gap-1.5">
                <UserPlus className="w-3.5 h-3.5" /> {creatingVendor ? "Creating…" : "Create Vendor"}
              </Button>
            )
          )}
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>Edit</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Contact</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <Row label="Email" value={staff.email || "—"} />
            <Row label="Phone" value={staff.phone || "—"} />
            <Row label="Facility" value={facility?.name || "—"} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Summary</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <Row label="Total Shifts" value={shifts.length} />
            <Row label="Completed" value={shifts.filter(s => s.status === "completed").length} />
            <Row label="Time Logs" value={timeLogs.length} />
          </CardContent>
        </Card>
      </div>

      {roleAssignments.length > 0 && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Roles & Pay</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {roleAssignments.map(ra => {
              const fac = facilities.find(f => f.id === ra.facility_id);
              return (
                <div key={ra.id} className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(ra.staff_role)] || ""}`}>
                      {staffRoleLabel(ra.staff_role)}
                    </Badge>
                    {ra.is_primary && <span className="text-xs text-primary font-medium">(primary)</span>}
                    {ra.status === "inactive" && <span className="text-xs text-muted-foreground">(inactive)</span>}
                    <span className="text-muted-foreground">@ {fac?.name || ra.facility_id}</span>
                  </div>
                  {showPayroll && (ra.pay_rate || ra.pay_frequency) && (
                    <span className="text-foreground whitespace-nowrap">
                      {ra.pay_rate != null && ra.pay_rate !== "" && `$${Number(ra.pay_rate).toLocaleString()} / ${ra.pay_rate_type || "—"}`}
                      {ra.pay_frequency && <span className="text-muted-foreground"> · {ra.pay_frequency.replace(/_/g, " ")}</span>}
                    </span>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Tax ID stays at the staff level. Pay moved to per-role rows above;
          the legacy staff-level pay card only shows for pre-backfill staff
          that have no role assignments carrying pay. */}
      {showPayroll && (
        staff.tax_id_last4 ||
        (roleAssignments.length === 0 && (staff.pay_rate || staff.pay_frequency))
      ) && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Tax & Pay</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {staff.tax_id_last4 && <Row label="Tax ID" value={`···-··-${staff.tax_id_last4} (${staff.tax_id_type?.toUpperCase() || "—"})`} />}
            {roleAssignments.length === 0 && staff.pay_rate && <Row label="Pay Rate" value={`$${staff.pay_rate.toLocaleString()} / ${staff.pay_rate_type || "—"}`} />}
            {roleAssignments.length === 0 && staff.pay_frequency && <Row label="Frequency" value={staff.pay_frequency.replace(/_/g, " ")} />}
            {roleAssignments.length === 0 && staff.pay_cycle_start_date && <Row label="Cycle Start" value={staff.pay_cycle_start_date} />}
          </CardContent>
        </Card>
      )}

      {/* Shifts */}
      <Card className="mb-4">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-sm text-muted-foreground">Recent Shifts</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {recentShifts.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No shifts yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentShifts.map(s => (
                  <TableRow key={s.id}>
                    <TableCell className="text-sm">{formatDateOnly(s.shift_date)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatHHMM(s.start_time)} – {formatHHMM(s.end_time)}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs capitalize ${SHIFT_COLORS[s.status] || ""}`}>{s.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Time Logs */}
      <Card className="mb-4">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
            <Clock className="w-4 h-4" /> Recent Time Logs
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {recentLogs.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No time logs yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Clock In</TableHead>
                  <TableHead>Clock Out</TableHead>
                  <TableHead>Hours</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentLogs.map(l => (
                  <TableRow key={l.id}>
                    <TableCell className="text-sm">{formatDateTimePT(l.clock_in_time)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {l.clock_out_time ? formatDateTimePT(l.clock_out_time) : <span className="text-amber-600 font-medium">Active</span>}
                    </TableCell>
                    <TableCell className="text-sm">{hoursWorked(l)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Documents */}
      <StaffDocumentsTab
        staffId={staff.id}
        staffName={staff.full_name || `${staff.first_name || ""} ${staff.last_name || ""}`.trim()}
        careHomeSlug="abounding-peace-elderly-care"
      />

      <StaffFormDialog open={editOpen} onOpenChange={setEditOpen} staff={staff} />
      <ShiftFormDialog open={shiftOpen} onOpenChange={setShiftOpen} preselectedStaffId={staff.id} />
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-foreground">{value}</span>
    </div>
  );
}