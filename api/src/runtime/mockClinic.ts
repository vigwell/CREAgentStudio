/**
 * Demo clinic API (external API flow): availability and booking with made-up
 * data, so an agent with API call blocks can be tried end to end without a
 * real clinic system. Not patient data; bookings live in memory only.
 * Calls need the header "X-Api-Key: demo-key" (a demo value, not a secret).
 */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export const MOCK_API_KEY = "demo-key";
const DEPARTMENTS: Record<string, { room: string; times: string[] }> = {
  mri: { room: "MRI 1", times: ["08:00", "09:30", "10:00", "11:30", "13:00", "14:30"] },
  ct: { room: "CT 2", times: ["08:15", "09:00", "10:45", "12:00", "15:15"] },
  ultrasound: { room: "US 3", times: ["08:30", "09:15", "10:00", "11:00", "13:30"] },
  xray: { room: "X-ray 1", times: ["08:00", "08:20", "08:40", "09:00", "09:20"] },
};

function slotsFor(department: string, date: string) {
  const d = DEPARTMENTS[department];
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (!d || day === 6) return []; // closed on Saturday
  const seed = createHash("sha256").update(`${department}|${date}`).digest();
  const times = d.times.filter((_, i) => seed[i] % 3 !== 0).slice(0, day === 5 ? 2 : 6); // Friday: short day
  return times.map((time) => ({ slotId: `${department}-${date}-${time.replace(":", "")}`, time, room: d.room }));
}

function authorised(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.headers["x-api-key"] === MOCK_API_KEY) return true;
  reply.code(401).send({ error: "unauthorized", message: "Send X-Api-Key: demo-key" });
  return false;
}

export function registerMockClinicRoutes(app: FastifyInstance) {
  const bookings = new Map<string, { bookingId: string; slotId: string; patientId: string }>(); // idempotency key → booking
  const taken = new Map<string, string>(); // slotId → idempotency key

  app.get("/mock/clinic/availability", async (req, reply) => {
    if (!authorised(req, reply)) return reply;
    const q = req.query as { department?: string; date?: string };
    const department = String(q.department ?? "").trim().toLowerCase();
    const date = String(q.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return reply.code(400).send({ error: "bad_date", message: "date must be YYYY-MM-DD" });
    if (!DEPARTMENTS[department]) return reply.code(404).send({ error: "unknown_department", message: `Departments: ${Object.keys(DEPARTMENTS).join(", ")}` });
    const slots = slotsFor(department, date).filter((s) => !taken.has(s.slotId));
    return { date, department, count: slots.length, slots, firstTime: slots[0]?.time ?? null, firstSlotId: slots[0]?.slotId ?? null };
  });

  app.post("/mock/clinic/bookings", async (req, reply) => {
    if (!authorised(req, reply)) return reply;
    const key = String(req.headers["idempotency-key"] ?? "");
    if (key && bookings.has(key)) return reply.code(200).send({ ...bookings.get(key)!, status: "booked", replayed: true });
    const b = (req.body ?? {}) as { patientId?: unknown; slotId?: unknown };
    const patientId = String(b.patientId ?? "").trim();
    const slotId = String(b.slotId ?? "").trim();
    const m = /^([a-z]+)-(\d{4}-\d{2}-\d{2})-(\d{4})$/.exec(slotId);
    if (!patientId || !m) return reply.code(400).send({ error: "bad_request", message: "patientId and slotId are required" });
    if (!slotsFor(m[1], m[2]).some((s) => s.slotId === slotId)) return reply.code(404).send({ error: "unknown_slot", message: "No such slot" });
    if (taken.has(slotId)) return reply.code(409).send({ error: "slot_taken", message: "This slot was just booked" });
    const booking = { bookingId: `BK-${createHash("sha256").update(slotId + patientId).digest("hex").slice(0, 8).toUpperCase()}`, slotId, patientId };
    taken.set(slotId, key || slotId);
    if (key) bookings.set(key, booking);
    return reply.code(201).send({ ...booking, status: "booked" });
  });
}
