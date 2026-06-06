import React, { createContext, useContext, useState } from "react";

const LLCCtx = createContext(null);

export function LLCProvider({ llcs, children }) {
  const [selectedLLCId, setSelectedLLCId] = useState("all");

  // "fac:xxxx" means a specific facility is selected — scope is all LLCs (facility filter
  // is handled downstream in the report components via selectedFacilityId)
  const isFacilityScope = selectedLLCId?.startsWith("fac:");
  const selectedFacilityId = isFacilityScope ? selectedLLCId.replace("fac:", "") : null;

  // Records store llc_id as the custom llc_id field (e.g. "LLC-0012"), NOT the entity's id.
  // scopeLLCIds must contain the llc_id field values so filters work correctly.
  const scopeLLCIds = (selectedLLCId === "all" || isFacilityScope)
    ? llcs.map(l => l.llc_id || l.id)
    : [llcs.find(l => l.id === selectedLLCId)?.llc_id || selectedLLCId];

  const currentLLC = llcs.find(l => l.id === selectedLLCId) || null;

  function autoPopulateLLCId(data) {
    if (selectedLLCId !== "all" && !isFacilityScope) return { ...data, llc_id: selectedLLCId };
    return data;
  }

  return (
    <LLCCtx.Provider value={{ selectedLLCId, setSelectedLLCId, allLLCs: llcs, llcs, currentLLC, scopeLLCIds, selectedFacilityId, autoPopulateLLCId }}>
      {children}
    </LLCCtx.Provider>
  );
}

export function useLLC() {
  const ctx = useContext(LLCCtx);
  if (!ctx) throw new Error("useLLC must be used within LLCProvider");
  return ctx;
}