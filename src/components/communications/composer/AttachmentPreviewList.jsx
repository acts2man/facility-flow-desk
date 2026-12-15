import React from "react";
import {
  Loader2, X, Paperclip,
  Image as ImageIcon, FileText, FileSpreadsheet,
  File as FileIcon,
} from "lucide-react";
import SignedImage from "@/components/ui/SignedImage";

/**
 * AttachmentPreviewList — renders pending + uploaded outbound attachments
 * for the composer (inline reply + ComposeEmailModal).
 *
 * Item shape: { name, url, uploading, previewUrl? }
 *   - `url` is the public/storage URL after upload completes (null while in
 *     flight)
 *   - `uploading` is true while the upload is in progress
 *   - `previewUrl` is an optional client-side preview URL for images
 *     (typically `URL.createObjectURL(file)` set by the parent at picker
 *     time). When present and the item is an image, the chip becomes a
 *     120px thumbnail. Otherwise a pill-shaped chip with a file icon.
 *
 * Theme-aware via shadcn CSS variables. No hard-coded colors.
 *
 * Props:
 *   attachments       array of items as described above
 *   onRemove(idx)     called when the user clicks the X on a chip/thumb
 */
export default function AttachmentPreviewList({ attachments, onRemove }) {
  if (!attachments || attachments.length === 0) return null;

  return (
    <div
      style={{
        display: "flex", flexWrap: "wrap", gap: "0.5rem",
        padding: "0.625rem 0.75rem",
        borderTop: "1px solid hsl(var(--border)/0.6)",
        borderBottom: "1px solid hsl(var(--border)/0.6)",
        background: "hsl(var(--muted)/0.25)",
      }}
    >
      {attachments.map((a, i) => {
        const isImage =
          isImageName(a.name) || (a.previewUrl && a.previewUrl.startsWith("blob:"));
        if (isImage) {
          return <ImageThumb key={i} item={a} index={i} onRemove={onRemove} />;
        }
        return <FileChip key={i} item={a} index={i} onRemove={onRemove} />;
      })}
    </div>
  );
}

function isImageName(name) {
  if (!name) return false;
  return /\.(png|jpe?g|gif|webp|svg|bmp|heic|avif)$/i.test(name);
}

function ImageThumb({ item, index, onRemove }) {
  const src = item.previewUrl || item.url || null;
  return (
    <div
      style={{
        position: "relative",
        width: "120px", height: "120px",
        borderRadius: "0.5rem",
        overflow: "hidden",
        border: "1px solid hsl(var(--border))",
        background: "hsl(var(--background))",
        boxShadow: "0 1px 3px hsl(var(--foreground)/0.06)",
      }}
    >
      {src ? (
        <SignedImage
          src={src}
          alt={item.name}
          style={{
            width: "100%", height: "100%", objectFit: "cover",
            display: "block",
            opacity: item.uploading ? 0.5 : 1,
            transition: "opacity 150ms ease",
          }}
        />
      ) : (
        <div style={{
          width: "100%", height: "100%",
          display: "flex", alignItems: "center", justifyContent: "center",
          color: "hsl(var(--muted-foreground))",
        }}>
          <ImageIcon style={{ width: "1.5rem", height: "1.5rem" }} />
        </div>
      )}
      {item.uploading && (
        <div style={{
          position: "absolute", inset: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          background: "hsl(var(--background)/0.4)",
        }}>
          <Loader2 style={{
            width: "1.25rem", height: "1.25rem",
            animation: "spin 0.8s linear infinite",
            color: "hsl(var(--foreground))",
          }} />
        </div>
      )}
      {!item.uploading && onRemove && (
        <button
          type="button"
          onClick={() => onRemove(index)}
          aria-label={`Remove ${item.name}`}
          title="Remove"
          style={{
            position: "absolute", top: "0.25rem", right: "0.25rem",
            width: "22px", height: "22px",
            borderRadius: "9999px",
            background: "hsl(var(--background)/0.85)",
            border: "1px solid hsl(var(--border))",
            color: "hsl(var(--foreground))",
            display: "flex", alignItems: "center", justifyContent: "center",
            cursor: "pointer",
            backdropFilter: "blur(4px)",
            transition: "background 120ms ease, color 120ms ease",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "hsl(var(--destructive)/0.95)";
            e.currentTarget.style.color = "hsl(var(--destructive-foreground))";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "hsl(var(--background)/0.85)";
            e.currentTarget.style.color = "hsl(var(--foreground))";
          }}
        >
          <X style={{ width: "0.75rem", height: "0.75rem" }} />
        </button>
      )}
      <div style={{
        position: "absolute", left: 0, right: 0, bottom: 0,
        padding: "0.25rem 0.5rem",
        background: "linear-gradient(180deg, transparent 0%, hsl(var(--background)/0.85) 100%)",
        fontSize: "0.6875rem",
        color: "hsl(var(--foreground))",
        whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
      }}>
        {item.name}
      </div>
    </div>
  );
}

function FileChip({ item, index, onRemove }) {
  const Icon = iconForFile(item.name);
  return (
    <div
      style={{
        display: "flex", alignItems: "center", gap: "0.5rem",
        height: "28px",
        padding: "0 0.25rem 0 0.75rem",
        borderRadius: "9999px",
        background: "hsl(var(--background))",
        border: "1px solid hsl(var(--border))",
        color: "hsl(var(--foreground))",
        fontSize: "0.75rem",
        maxWidth: "240px",
      }}
    >
      {item.uploading
        ? <Loader2 style={{
            width: "0.875rem", height: "0.875rem", flexShrink: 0,
            animation: "spin 0.8s linear infinite",
            color: "hsl(var(--muted-foreground))",
          }} />
        : <Icon style={{ width: "0.875rem", height: "0.875rem", flexShrink: 0, color: "hsl(var(--muted-foreground))" }} />}
      <span style={{
        overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        maxWidth: "180px",
      }}>{item.name}</span>
      {!item.uploading && onRemove && (
        <button
          type="button"
          onClick={() => onRemove(index)}
          aria-label={`Remove ${item.name}`}
          title="Remove"
          style={{
            width: "20px", height: "20px",
            borderRadius: "9999px",
            background: "transparent",
            border: "none",
            color: "hsl(var(--muted-foreground))",
            display: "flex", alignItems: "center", justifyContent: "center",
            cursor: "pointer",
            flexShrink: 0,
            transition: "color 120ms ease, background 120ms ease",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = "hsl(var(--destructive))";
            e.currentTarget.style.background = "hsl(var(--destructive)/0.1)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = "hsl(var(--muted-foreground))";
            e.currentTarget.style.background = "transparent";
          }}
        >
          <X style={{ width: "0.75rem", height: "0.75rem" }} />
        </button>
      )}
    </div>
  );
}

function iconForFile(name) {
  const ext = (name || "").toLowerCase().split(".").pop();
  if (["pdf"].includes(ext)) return FileText;
  if (["xls", "xlsx", "csv"].includes(ext)) return FileSpreadsheet;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(ext)) return ImageIcon;
  if (["doc", "docx", "txt", "rtf", "md"].includes(ext)) return FileText;
  return FileIcon;
}
