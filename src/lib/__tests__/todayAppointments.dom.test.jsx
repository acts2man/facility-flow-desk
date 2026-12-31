// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import fs from "node:fs";
import TodayAppointmentsSection from "@/components/overseer/TodayAppointmentsSection";
import { todaysAppointments, appointmentTimeLine, appointmentHomeLine, appointmentWhatLine } from "@/lib/todayAppointments";

const home = (id, n, name) => ({ facility_id: id, home_number: n, home_name: name });
const answer = {
  ok: true, today: "2026-12-30",
  items: [
    { id: "appointment:a", source: "appointment", date: "2026-12-30", time: "14:00", status: "scheduled", resident_name: "Mary Smith",
      home: home("f1", "21", "Elm"), destination: "Dr. Lee", purpose: "Checkup", link: "/residents/r1?tab=transportation" },
    { id: "appointment:b", source: "appointment", date: "2026-12-30", time: null, status: "scheduled", resident_name: "Ann Brown",
      home: home("f2", "16", "Oak"), destination: "Lab", purpose: "", link: "/residents/r2?tab=transportation" },
    { id: "appointment:c", source: "appointment", date: "2026-12-30", time: "09:30", status: "scheduled", resident_name: "Joe Park",
      home: home("f1", "21", "Elm"), destination: "", purpose: "Dentist", link: "/residents/r3?tab=transportation" },
    { id: "appointment:d", source: "appointment", date: "2026-12-30", time: "08:00", status: "cancelled", resident_name: "Gone Person",
      home: home("f1", "21", "Elm") },
    { id: "task:1", source: "task", date: "2026-12-30", title: "Get ready for the appointment" },
    { id: "birthday:1", source: "birthday", date: "2026-12-30", title: "X turns 90" },
  ],
};

async function mount(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MemoryRouter>{ui}</MemoryRouter>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  return el;
}

describe("todaysAppointments", () => {
  it("keeps only today's appointments, drops canceled ones, timed first by time", () => {
    const list = todaysAppointments(answer);
    expect(list.map((x) => x.id)).toEqual(["appointment:c", "appointment:a", "appointment:b"]);
  });
  it("narrows to one home when a home is open", () => {
    expect(todaysAppointments(answer, { facilityId: "f2" }).map((x) => x.id)).toEqual(["appointment:b"]);
  });
  it("reads labels plainly", () => {
    const [c, a, b] = todaysAppointments(answer);
    expect(appointmentTimeLine(c)).toBe("9:30 AM");
    expect(appointmentTimeLine(b)).toBe("Time not set");
    expect(appointmentHomeLine(a)).toBe("Home #21 Elm");
    expect(appointmentWhatLine(a)).toBe("Dr. Lee - Checkup");
  });
  it("tolerates a bad answer", () => {
    expect(todaysAppointments(null)).toEqual([]);
    expect(todaysAppointments({ items: "x" })).toEqual([]);
  });
});

describe("TodayAppointmentsSection", () => {
  it("lists today's appointments under one heading", async () => {
    const el = await mount(<TodayAppointmentsSection fetcher={async () => answer} />);
    expect(el.querySelectorAll("[data-testid=today-appointment]")).toHaveLength(3);
    expect(el.textContent).toContain("Appointments today");
    expect(el.textContent).toContain("2:00 PM - Mary Smith");
    expect(el.textContent).not.toContain("Gone Person");
  });
  it("draws nothing when there are none or the call fails", async () => {
    let el = await mount(<TodayAppointmentsSection fetcher={async () => ({ ok: true, today: "2026-12-30", items: [] })} />);
    expect(el.querySelector("[data-testid=today-appointments]")).toBeNull();
    el = await mount(<TodayAppointmentsSection fetcher={async () => { throw new Error("x"); }} />);
    expect(el.querySelector("[data-testid=today-appointments]")).toBeNull();
  });
  it("is a list only: it calls no task or write function", () => {
    const src = fs.readFileSync("src/components/overseer/TodayAppointmentsSection.jsx", "utf8");
    expect(src).not.toMatch(/\.rpc\(|Task\.|insert|update\(/);
    expect(src).toMatch(/calendarRead/);
  });
});
