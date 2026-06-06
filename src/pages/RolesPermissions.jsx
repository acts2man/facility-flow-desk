import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Shield, ChevronDown, Trash2, Plus } from "lucide-react";

const ROLE_DEFINITIONS = [
  { value: "placement_agent", label: "Placement Agent", color: "bg-blue-100 text-blue-800", description: "Lead management and placement workflow" },
  { value: "care_home_staff", label: "Caregiver", color: "bg-green-100 text-green-800", description: "Care home daily operations, restricted scope" },
  { value: "care_home_admin", label: "Home Admin", color: "bg-teal-100 text-teal-800", description: "Care home admin functions for their home" },
  { value: "care_home_director", label: "Home Director", color: "bg-cyan-100 text-cyan-800", description: "Full access to assigned homes" },
  { value: "executive_director", label: "Executive Director", color: "bg-indigo-100 text-indigo-800", description: "Cross-home visibility and system access" },
  { value: "office_manager", label: "Office Manager", color: "bg-violet-100 text-violet-800", description: "Full operational access — same as Executive Director except no Security tab and no View As User." },
  { value: "accounting_manager", label: "Accounting Manager", color: "bg-yellow-100 text-yellow-800", description: "Full billing, invoices, payments, collections, GL. Default view: Billing Dashboard." },
  { value: "resident_services_coordinator", label: "Resident Services Coordinator (RSC)", color: "bg-rose-100 text-rose-800", description: "Manages resident onboarding, activation, move-in compliance, and serves as backup accountant. Default view: Pending Activations." },
  { value: "compliance_manager", label: "Compliance Manager", color: "bg-orange-100 text-orange-800", description: "Cross-cutting compliance and audit" },
  { value: "app_manager", label: "App Manager", color: "bg-purple-100 text-purple-800", description: "System-wide admin access" },
  { value: "it_department", label: "IT Department", color: "bg-slate-100 text-slate-800", description: "Full system access — same privileges as App Manager" }
];

const ROLE_PERMISSIONS = {
  placement_agent: ["View Leads", "Manage Leads", "View Assessments", "Create Assessments", "View Care Homes (Basic)", "View Pipeline"],
  care_home_staff: ["Clock In/Out", "View Own Timesheet", "View Assigned Care Home", "View Residents (Basic)", "Upload Activity Photos"],
  care_home_admin: ["All Care Home Staff Permissions", "Approve Timesheet Edits", "Manage Staff Schedules", "Verify Compliance Tasks"],
  care_home_director: ["All Home Admin Permissions", "Override Compliance", "Publish Schedules", "Escalate Incidents"],
  executive_director: ["Full System Access", "View All Residents", "View All Compliance", "View Executive Reports"],
  office_manager: ["Full System Access (except Security tab)", "View All Residents", "View All Compliance", "View Executive Reports", "System Settings access", "No View As User access", "Payroll access"],
  accounting_manager: ["Full Billing & Invoices", "Manage Payments", "View Collections", "GL Access", "View Residents (Full)", "View WrapPacket Status", "View Pending Activations (backup)", "Default Landing: Billing Dashboard"],
  resident_services_coordinator: ["All Accounting Manager permissions", "Manage Pending Activations", "Edit Resident Records", "Upload WrapPacket Documents", "Complete Activation Wizard", "View All Care Homes", "Verify Compliance Tasks", "Manage Resident Documents", "Receive Activation/Billing Alerts", "Default Landing: Pending Activations"],
  compliance_manager: ["View All Care Homes", "Verify Compliance Tasks", "View All Incidents", "Audit Compliance"],
  app_manager: ["Full System Access", "Manage Users", "Configure System Settings"],
  it_department: ["Full System Access", "Manage Users", "Configure System Settings"]
};

export default function RolesPermissions() {
  const [users, setUsers] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [selectedRole, setSelectedRole] = useState("placement_agent");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedUser, setExpandedUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [usersRes, assignmentData] = await Promise.all([
          base44.functions.invoke('listAllUsers', {}),
          base44.entities.FunctionalAssignment.list("-created_date", 500) || []
        ]);
        setUsers(usersRes?.data?.users || []);
        setAssignments(assignmentData);
      } catch (error) {
        console.error("Error loading data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const userAssignments = users.map(user => ({
    ...user,
    assignments: assignments.filter(a => a.user_email === user.email)
  }));

  const displayName = (u) =>
    u.first_name && u.last_name ? `${u.first_name} ${u.last_name}` : u.first_name || u.last_name || "No Name Set";

  const filteredUsers = userAssignments.filter(u =>
    !searchQuery || displayName(u).toLowerCase().includes(searchQuery.toLowerCase()) || u.email?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <>
      <PageHeader
        title="Roles & Permissions"
        description="Users can hold multiple roles — permissions are combined"
      />

      {isLoading ? (
        <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>
      ) : (
        <div className="grid lg:grid-cols-3 gap-6">
          {/* Left: Role Definitions */}
          <div>
            <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center"><Shield className="w-4 h-4 text-gray-700" /></div>
              Role Definitions
            </h3>
            <div className="space-y-2">
              {ROLE_DEFINITIONS.map(role => (
                <Card
                  key={role.value}
                  className={`cursor-pointer transition-all ${selectedRole === role.value ? 'ring-2 ring-gray-900' : ''}`}
                  onClick={() => setSelectedRole(role.value)}
                >
                  <CardContent className="pt-4">
                    <div className="flex items-start gap-3">
                      <Badge className={`${role.color} text-xs shrink-0`}>{role.label}</Badge>
                      <div className="flex-1">
                        <p className="text-sm font-medium text-foreground">{role.label}</p>
                        <p className="text-xs text-muted-foreground mt-1">{role.description}</p>
                      </div>
                    </div>
                    {selectedRole === role.value && (
                      <div className="mt-3 pt-3 border-t">
                        <p className="text-xs font-medium text-foreground mb-2">Permissions:</p>
                        <ul className="space-y-1">
                          {ROLE_PERMISSIONS[role.value]?.map((perm, idx) => (
                            <li key={idx} className="text-xs text-muted-foreground flex items-center gap-2">
                              <span className="w-1 h-1 bg-green-500 rounded-full"></span>
                              {perm}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>

          {/* Right: User Assignments */}
          <div className="lg:col-span-2">
            <h3 className="text-lg font-semibold mb-4">User Role Assignments</h3>
            <div className="mb-4">
              <Input
                placeholder="Search by name or email..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>
            <Card>
              <CardContent className="pt-6 space-y-3 max-h-[600px] overflow-y-auto">
                {filteredUsers.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No users found</p>
                ) : (
                  filteredUsers.map(user => (
                    <div key={user.id} className="border rounded-lg p-4">
                      <div className="flex items-start gap-3 mb-3">
                        <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-700">
                           {user.first_name?.substring(0, 1).toUpperCase() || "?"}
                        </div>
                        <div className="flex-1">
                          <p className="font-medium text-foreground">{displayName(user)}</p>
                          <p className="text-xs text-muted-foreground">{user.email}</p>
                        </div>
                        <Button 
                          variant="ghost" 
                          size="icon" 
                          onClick={() => setExpandedUser(expandedUser === user.id ? null : user.id)}
                          className={`transition-transform ${expandedUser === user.id ? 'rotate-180' : ''}`}
                        >
                          <ChevronDown className="w-4 h-4" />
                        </Button>
                      </div>
                      {expandedUser === user.id && (
                        <div className="flex flex-wrap gap-2">
                          {user.is_admin && <Badge className="bg-red-100 text-red-800 text-xs">Platform Admin</Badge>}
                          {user.assignments.length === 0 ? (
                            <span className="text-xs text-muted-foreground">No functional roles assigned</span>
                          ) : (
                            user.assignments.map(assign => {
                              const roleDef = ROLE_DEFINITIONS.find(r => r.value === assign.assigned_role);
                              return <Badge key={assign.id} className={`${roleDef?.color} text-xs`}>{roleDef?.label}</Badge>;
                            })
                          )}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}