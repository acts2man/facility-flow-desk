import React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ArrowLeft, Copy, Download, Printer, Save } from "lucide-react";

export function GeneratorHeader({ gradient, icon: Icon, iconBg, title, onBack, onCopy, onDownload, onPrint, onSave, copyMessage }) {
  return (
    <div className={`bg-gradient-to-r ${gradient} text-white p-6 sticky top-0 z-10`}>
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="text-white hover:bg-white/20 gap-2"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </Button>
            <div className={`p-2 rounded-lg ${iconBg}`}>
              <Icon className="w-6 h-6 text-white" />
            </div>
            <h1 className="text-xl font-bold">{title}</h1>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onCopy} className="text-white hover:bg-white/20 gap-2">
              <Copy className="w-4 h-4" />
              Copy
            </Button>
            <Button variant="ghost" size="sm" onClick={onDownload} className="text-white hover:bg-white/20 gap-2">
              <Download className="w-4 h-4" />
              Download
            </Button>
            <Button variant="ghost" size="sm" onClick={onPrint} className="text-white hover:bg-white/20 gap-2">
              <Printer className="w-4 h-4" />
              Print
            </Button>
            {onSave && (
              <Button size="sm" onClick={onSave} className="bg-white/20 hover:bg-white/30 text-white border border-white/30 gap-2">
                <Save className="w-4 h-4" />
                Save Document
              </Button>
            )}
          </div>
        </div>
        {copyMessage && (
          <div className="text-center text-white/80 text-sm mt-2">{copyMessage}</div>
        )}
      </div>
    </div>
  );
}

export function PreviewDialog({ open, onClose, title, content }) {
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl h-[90vh] flex flex-col p-0">
        <DialogHeader className="p-6 border-b shrink-0">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex-grow overflow-y-auto bg-gray-100 p-8">
          <div className="max-w-3xl mx-auto bg-white shadow-lg p-12">
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed">{content}</pre>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PrintStyle() {
  return (
    <style>{`
      @media screen { .print-only { display: none !important; } }
      @media print {
        body * { visibility: hidden; }
        .print-only, .print-only * { visibility: visible; }
        .print-only { position: absolute; left: 0; top: 0; width: 100%; background: white; }
      }
      @page { size: letter; margin: 0.75in; margin-top: 0.5in; }
    `}</style>
  );
}

export function SectionCard({ number, icon: Icon, iconColor, title, children }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="p-4 border-b border-gray-100 flex items-center gap-3">
        <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white ${iconColor}`}>
          {number}
        </div>
        {Icon && <Icon className="w-4 h-4 text-gray-500" />}
        <h3 className="font-semibold text-gray-800">{title}</h3>
      </div>
      <div className="p-5 space-y-4">{children}</div>
    </div>
  );
}

export function SummaryField({ label, value }) {
  return (
    <div className="p-3 bg-white rounded-lg">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="font-semibold text-gray-900 text-sm">
        {value || <span className="text-gray-300 font-normal italic">Not provided</span>}
      </p>
    </div>
  );
}

export function YesNoRadio({ field, value, onChange, labelYes = "Yes", labelNo = "No" }) {
  return (
    <div className="flex gap-6 mt-2">
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="radio"
          name={field}
          checked={value === true}
          onChange={() => onChange(field, true)}
          className="accent-primary"
        />
        <span className="text-sm">{labelYes}</span>
      </label>
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="radio"
          name={field}
          checked={value === false}
          onChange={() => onChange(field, false)}
          className="accent-primary"
        />
        <span className="text-sm">{labelNo}</span>
      </label>
    </div>
  );
}

export function ImportantNotice({ color = "red", children }) {
  const colors = {
    red: "bg-red-50 border-red-200 text-red-800",
    amber: "bg-amber-50 border-amber-200 text-amber-800",
    blue: "bg-blue-50 border-blue-200 text-blue-800",
  };
  return (
    <div className={`rounded-lg border p-4 ${colors[color]}`}>
      <p className="text-sm font-medium">{children}</p>
    </div>
  );
}

export function useGeneratorActions(generateContent, docName, docType, editingDocument, onBack, onSave) {
  const [copyMessage, setCopyMessage] = React.useState("");
  const [isPreviewOpen, setIsPreviewOpen] = React.useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(generateContent());
    setCopyMessage("Copied to clipboard!");
    setTimeout(() => setCopyMessage(""), 3000);
  };

  const handleDownload = () => {
    const blob = new Blob([generateContent()], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
    const date = new Date().toISOString().split("T")[0];
    link.download = `${docType}_${date}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => window.print();

  const handleSave = (formData) => {
    const content = generateContent();
    const size = `${Math.ceil(new Blob([content]).size / 1024)} KB`;
    onSave({
      name: docName || `${docType} — ${new Date().toLocaleDateString()}`,
      type: docType,
      size,
      content,
      tags: [docType, "generated"],
      metadata: formData,
    });
  };

  return { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave };
}