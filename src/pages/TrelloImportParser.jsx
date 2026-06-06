import React, { useState, useCallback, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import { Upload, FileText, Image, Paperclip, CheckSquare, Users, List, Calendar, ChevronDown, ChevronUp, Wand2 } from "lucide-react";
import { Link } from "react-router-dom";

function StatCard({ icon: Icon, label, value, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function parseTrelloBoard(json) {
  const board = json;

  // Build list map
  const listMap = {};
  (board.lists || []).forEach(l => { listMap[l.id] = l.name; });

  // Build member map
  const memberMap = {};
  (board.members || []).forEach(m => { memberMap[m.id] = m.fullName || m.username; });

  // Build checklist map
  const checklistMap = {};
  (board.checklists || []).forEach(cl => {
    checklistMap[cl.id] = {
      name: cl.name,
      items: (cl.checkItems || []).map(item => ({
        name: item.name,
        state: item.state,
        due: item.due || null,
      })),
    };
  });

  const IMAGE_EXTS = /\.(jpg|jpeg|png|gif|webp|bmp|svg|heic|tiff)(\?|$)/i;
  const DOC_EXTS   = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|zip)(\?|$)/i;

  const parsedCards = [];
  let totalAttachments = 0;
  let totalImages = 0;
  let totalDocuments = 0;
  let totalChecklistItems = 0;

  (board.cards || []).forEach(card => {
    if (card.closed) return; // skip archived

    const listName = listMap[card.idList] || "Unknown List";

    const attachments = (card.attachments || []).map(att => {
      const isImage = IMAGE_EXTS.test(att.name || att.url || "");
      const isDoc   = DOC_EXTS.test(att.name || att.url || "");
      totalAttachments++;
      if (isImage) totalImages++;
      if (isDoc)   totalDocuments++;
      return {
        id: att.id,
        name: att.name,
        url: att.url,
        mimeType: att.mimeType || null,
        bytes: att.bytes || 0,
        date: att.date || null,
        isImage,
        isDoc,
      };
    });

    const checklists = (card.idChecklists || []).map(clId => {
      const cl = checklistMap[clId];
      if (!cl) return null;
      totalChecklistItems += cl.items.length;
      return cl;
    }).filter(Boolean);

    const members = (card.idMembers || []).map(mid => memberMap[mid] || mid);

    const labels = (card.labels || []).map(l => l.name).filter(Boolean);

    parsedCards.push({
      id: card.id,
      name: card.name,
      description: card.desc || "",
      listName,
      listId: card.idList,
      attachments,
      checklists,
      members,
      labels,
      due: card.due || null,
      dueComplete: card.dueComplete || false,
      dateLastActivity: card.dateLastActivity || null,
      shortLink: card.shortLink || null,
      url: card.shortUrl || null,
    });
  });

  // Group by list
  const byList = {};
  parsedCards.forEach(c => {
    if (!byList[c.listName]) byList[c.listName] = [];
    byList[c.listName].push(c);
  });

  return {
    boardName: board.name,
    boardId: board.id,
    totalCards: parsedCards.length,
    totalLists: Object.keys(listMap).length,
    totalAttachments,
    totalImages,
    totalDocuments,
    totalOtherAttachments: totalAttachments - totalImages - totalDocuments,
    totalChecklistItems,
    totalMembers: Object.keys(memberMap).length,
    cards: parsedCards,
    byList,
    lists: board.lists || [],
    members: board.members || [],
    labelNames: board.labelNames || {},
  };
}

function CardRow({ card }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border rounded-lg overflow-hidden">
      <button
        className="w-full flex items-center justify-between px-4 py-3 bg-card hover:bg-accent transition-colors text-left"
        onClick={() => setOpen(v => !v)}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-medium text-foreground truncate">{card.name}</span>
          <div className="flex gap-1.5 shrink-0">
            {card.attachments.length > 0 && (
              <Badge variant="outline" className="text-xs">{card.attachments.length} attach</Badge>
            )}
            {card.checklists.length > 0 && (
              <Badge variant="outline" className="text-xs">{card.checklists.reduce((s, c) => s + c.items.length, 0)} tasks</Badge>
            )}
            {card.labels.map(l => (
              <Badge key={l} className="text-xs bg-secondary text-secondary-foreground">{l}</Badge>
            ))}
          </div>
        </div>
        {open ? <ChevronUp className="w-4 h-4 shrink-0 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <div className="px-4 py-3 border-t bg-muted/30 space-y-3 text-sm">
          {card.description && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Description</p>
              <p className="text-foreground whitespace-pre-wrap text-xs">{card.description}</p>
            </div>
          )}
          {card.members.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Members</p>
              <p className="text-xs">{card.members.join(", ")}</p>
            </div>
          )}
          {card.due && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Due Date</p>
              <p className="text-xs">{new Date(card.due).toLocaleDateString()} {card.dueComplete ? "✓ Complete" : "⏳ Pending"}</p>
            </div>
          )}
          {card.attachments.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Attachments ({card.attachments.length})</p>
              <div className="space-y-1">
                {card.attachments.map(att => (
                  <div key={att.id} className="flex items-center gap-2">
                    {att.isImage ? <Image className="w-3 h-3 text-blue-500 shrink-0" /> : <FileText className="w-3 h-3 text-orange-500 shrink-0" />}
                    <a href={att.url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline truncate max-w-xs">{att.name}</a>
                    {att.bytes > 0 && <span className="text-xs text-muted-foreground shrink-0">({(att.bytes / 1024).toFixed(0)} KB)</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
          {card.checklists.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Checklists</p>
              {card.checklists.map((cl, i) => (
                <div key={i} className="mb-2">
                  <p className="text-xs font-medium mb-0.5">{cl.name}</p>
                  {cl.items.map((item, j) => (
                    <div key={j} className="flex items-center gap-2 ml-2">
                      <span>{item.state === "complete" ? "✅" : "⬜"}</span>
                      <span className="text-xs text-muted-foreground">{item.name}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function TrelloImportParser() {
  const [parsed, setParsed] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedList, setSelectedList] = useState(null);

  const handleFile = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoading(true);
    setError(null);
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const json = JSON.parse(ev.target.result);
        const result = parseTrelloBoard(json);
        setParsed(result);
        setSelectedList(null);
      } catch (err) {
        setError("Failed to parse JSON: " + err.message);
      } finally {
        setLoading(false);
      }
    };
    reader.readAsText(file);
  }, []);

  // Auto-load from the uploaded URL
  const loadFromUrl = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("https://media.base44.com/files/public/69c4c32065e536b51efb03db/60aaa2dcf_48EikxSV-15-abounding-peace.json");
      const json = await res.json();
      const result = parseTrelloBoard(json);
      setParsed(result);
      setSelectedList(null);
    } catch (err) {
      setError("Failed to fetch/parse: " + err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Auto-parse on mount
  React.useEffect(() => { loadFromUrl(); }, []);

  const displayCards = parsed
    ? (selectedList
        ? (parsed.byList[selectedList] || [])
        : parsed.cards)
    : [];

  return (
    <div>
      <PageHeader
        title="Trello Import — 15 Abounding Peace"
        description="Parsed board data. Review before mapping to CRM."
      >
        <Link to="/trello-import-wizard">
          <Button size="sm" className="gap-2">
            <Wand2 className="w-4 h-4" />Launch Import Wizard
          </Button>
        </Link>
        <label className="cursor-pointer">
          <Button variant="outline" size="sm" asChild>
            <span><Upload className="w-4 h-4 mr-2" />Load Different File</span>
          </Button>
          <input type="file" accept=".json" className="hidden" onChange={handleFile} />
        </label>
      </PageHeader>

      {loading && (
        <div className="flex items-center justify-center h-40">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-primary rounded-full animate-spin" />
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700 text-sm mb-6">{error}</div>
      )}

      {parsed && (
        <>
          {/* Summary Stats */}
          <div className="mb-2">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Board: {parsed.boardName}</h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 mb-8">
            <StatCard icon={List}        label="Lists"        value={parsed.totalLists} />
            <StatCard icon={FileText}    label="Cards"        value={parsed.totalCards} accent="bg-primary" />
            <StatCard icon={Paperclip}   label="Attachments"  value={parsed.totalAttachments} />
            <StatCard icon={Image}       label="Images"       value={parsed.totalImages} accent="bg-blue-500" />
            <StatCard icon={FileText}    label="Documents"    value={parsed.totalDocuments} accent="bg-orange-500" />
            <StatCard icon={Paperclip}   label="Other Files"  value={parsed.totalOtherAttachments} />
            <StatCard icon={CheckSquare} label="Checklist Items" value={parsed.totalChecklistItems} />
            <StatCard icon={Users}       label="Members"      value={parsed.totalMembers} />
          </div>

          {/* Members */}
          {parsed.members.length > 0 && (
            <div className="mb-6">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-2">Board Members</h2>
              <div className="flex flex-wrap gap-2">
                {parsed.members.map(m => (
                  <Badge key={m.id} variant="outline">{m.fullName || m.username}</Badge>
                ))}
              </div>
            </div>
          )}

          {/* Lists filter */}
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-2">Filter by List</h2>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setSelectedList(null)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${!selectedList ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-accent border-border"}`}
              >
                All ({parsed.totalCards})
              </button>
              {Object.entries(parsed.byList).map(([listName, cards]) => (
                <button
                  key={listName}
                  onClick={() => setSelectedList(listName)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${selectedList === listName ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-accent border-border"}`}
                >
                  {listName} ({cards.length})
                </button>
              ))}
            </div>
          </div>

          {/* Cards */}
          <div className="space-y-2">
            {displayCards.map(card => (
              <CardRow key={card.id} card={card} />
            ))}
            {displayCards.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-8">No cards in this list.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}