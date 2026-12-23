import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Pencil } from "lucide-react";
import { Info } from "lucide-react";

export default function DunningTemplates() {
  const [templates, setTemplates] = useState([]);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [formData, setFormData] = useState({
    stage: "day_1",
    name: "",
    subject: "",
    email_body: "",
    letter_body: "",
    attach_statement: false,
    create_task: false,
    task_type: "",
    certified_mail_flag: false,
    active: true
  });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadTemplates = async () => {
      try {
        const data = await base44.entities.DunningTemplate?.list("-created_date", 100) || [];
        setTemplates(data);
      } catch (error) {
        console.error("Error loading templates:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadTemplates();
  }, []);

  const handleSave = async () => {
    try {
      if (editingTemplate) {
        await base44.entities.DunningTemplate?.update(editingTemplate.id, formData);
      } else {
        await base44.entities.DunningTemplate?.create(formData);
      }
      const updated = await base44.entities.DunningTemplate?.list("-created_date", 100) || [];
      setTemplates(updated);
      setEditingTemplate(null);
      setFormData({ stage: "day_1", name: "", subject: "", email_body: "", letter_body: "", attach_statement: false, create_task: false, task_type: "", certified_mail_flag: false, active: true });
    } catch (error) {
      console.error("Error saving template:", error);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Dunning Templates"
        description="Manage automated collection notice templates"
      />

      {editingTemplate || !editingTemplate ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>{editingTemplate ? "Edit Template" : "Create Template"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 max-md:grid-cols-1 gap-4">
              <div>
                <label className="text-sm font-medium">Stage</label>
                <Select value={formData.stage} onValueChange={v => setFormData({ ...formData, stage: v })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="day_1">Day 1 (Friendly Reminder)</SelectItem>
                    <SelectItem value="day_15">Day 15 (Past Due Notice)</SelectItem>
                    <SelectItem value="day_30">Day 30 (Demand Letter)</SelectItem>
                    <SelectItem value="day_60">Day 60 (Final Demand)</SelectItem>
                    <SelectItem value="day_90">Day 90+ (Collections Eligible)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium">Template Name</label>
                <Input value={formData.name} onChange={e => setFormData({ ...formData, name: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Email Subject</label>
              <Input value={formData.subject} onChange={e => setFormData({ ...formData, subject: e.target.value })} />
            </div>
            <div>
              <label className="text-sm font-medium">Email Body</label>
              <Textarea value={formData.email_body} onChange={e => setFormData({ ...formData, email_body: e.target.value })} rows={8} />
            </div>
            <div className="bg-blue-50 p-4 rounded-lg grid grid-cols-2 md:grid-cols-4 gap-4">
              {[{ field: "{{resident_first_name}}", desc: "First name" }, { field: "{{resident_last_name}}", desc: "Last name" }, { field: "{{balance_due}}", desc: "Total balance" }, { field: "{{days_overdue}}", desc: "Days overdue" }].map((item, idx) => (
                <div key={idx} className="min-w-0">
                  <p className="text-xs font-medium text-blue-900 break-all">{item.field}</p>
                  <p className="text-xs text-blue-700">{item.desc}</p>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              {[
                { label: "Attach Statement PDF", key: "attach_statement" },
                { label: "Create Follow-up Task", key: "create_task" },
                { label: "Requires Certified Mail", key: "certified_mail_flag" },
                { label: "Active", key: "active" }
              ].map(option => (
                <div key={option.key} className="flex items-center gap-2">
                  <Checkbox checked={formData[option.key]} onCheckedChange={v => setFormData({ ...formData, [option.key]: v })} />
                  <label className="text-sm">{option.label}</label>
                </div>
              ))}
            </div>
            <Button onClick={handleSave}>{editingTemplate ? "Save Changes" : "Create Template"}</Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Stage</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead>Options</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.length === 0 ? (
              <TableRow>
                <TableCell colSpan="6" className="text-center py-8">No templates found</TableCell>
              </TableRow>
            ) : (
              templates.map(template => (
                <TableRow key={template.id}>
                  <TableCell>
                    <Badge className="bg-blue-100 text-blue-800 text-xs">{template.stage?.replace(/_/g, ' ').toUpperCase()}</Badge>
                  </TableCell>
                  <TableCell className="font-medium">{template.name}</TableCell>
                  <TableCell className="text-sm">{template.subject}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {template.attach_statement && <Badge variant="outline" className="text-xs">Statement</Badge>}
                      {template.create_task && <Badge variant="outline" className="text-xs">Task</Badge>}
                      {template.certified_mail_flag && <Badge variant="outline" className="text-xs">Certified</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge className={template.active ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                      {template.active ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" onClick={() => { setEditingTemplate(template); setFormData(template); }}>
                      <Pencil className="w-4 h-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}