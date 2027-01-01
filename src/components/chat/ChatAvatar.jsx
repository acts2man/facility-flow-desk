import React from "react";
import { Users } from "lucide-react";
import { avatarColor, initials } from "@/lib/chatTeams";

export default function ChatAvatar({ name, group = false, size = 40 }) {
  return (
    <span aria-hidden="true" className="inline-flex items-center justify-center rounded-full text-white font-semibold shrink-0 select-none"
      style={{ width: size, height: size, fontSize: size * 0.38, background: avatarColor(name) }}>
      {group ? <Users style={{ width: size * 0.5, height: size * 0.5 }} /> : initials(name)}
    </span>
  );
}
