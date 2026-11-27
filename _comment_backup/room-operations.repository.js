/**
 * โครงสร้างไฟล์: api/modules/room-operations/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล งานสถานะห้องและความเสียหาย
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║        คำอธิบายโมดูล Room Operations Repository (ภาษาไทย)           ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "การดำเนินงานห้องพัก" — ทำความสะอาด, รายงานความเสียหาย,
// ปิด/เปิดห้อง, ประวัติเหตุการณ์ ใช้ RoomEvent chain pattern
// (เหตุการณ์เชื่อมกันผ่าน related_event_id)
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// RoomEvent — เหตุการณ์ของห้อง (ทุกอย่างเก็บที่นี่)
//   - room_event_id    : PK
//   - room_id          : FK → Room
//   - event_type       : ชนิดเหตุการณ์ (ดูด้านล่าง)
//   - related_event_id : เชื่อมกับเหตุการณ์ก่อนหน้า (chain)
//   - performed_by     : พนักงานที่ทำ
//   - notes            : หมายเหตุ
//   - photo_reference  : รูปภาพ (สำหรับ damage)
//   - effective_from, effective_to : ช่วงเวลา (สำหรับ closure)
//   - created_at
//
// ── Event Types (ชนิดเหตุการณ์) ─────────────────────────────────────
// CLEANING_QUEUED     → CLEANING_STARTED    → CLEANING_COMPLETED
// (แม่บ้านรับงาน)      (เริ่มทำ)              (ทำเสร็จ)
//
// ROOM_CLOSED         → ROOM_REOPENED
// (ปิดห้อง)             (เปิดห้องใหม่)
//
// DAMAGE_REPORTED     → DAMAGE_REVIEWED     → DAMAGE_RESOLVED
// (รายงานเสียหาย)      (ตรวจสอบแล้ว)         (ซ่อมเสร็จ)
//
// Room — ห้องพัก (อัปเดต room_status ตามเหตุการณ์)
//   - room_status: AVAILABLE, OCCUPIED, NEEDS_CLEANING, OUT_OF_SERVICE
//   - status_version: ใช้ optimistic concurrency
//
// ══════════════════════════════════════════════════════════════════════
// METHODS
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: listCleaning() ──────────────────────────────────────────
// ดึงงานทำความสะอาดที่ยังไม่เสร็จ
// = CLEANING_QUEUED events ที่ยังไม่มี CLEANING_COMPLETED ชี้กลับ
// JOIN Room + RoomType เพื่อแสดงข้อมูลห้อง
//
// ── Method: cleaning(eventId, action, principal) ────────────────────
// จัดการงานทำความสะอาด (START หรือ COMPLETE)
// ขั้นตอน (ใน transaction):
//   action='START':
//     1. Lock event (FOR UPDATE) + ตรวจว่าเป็น CLEANING_QUEUED
//     2. ตรวจว่ายังไม่มี CLEANING_STARTED ชี้กลับ (ป้องกันซ้ำ)
//     3. INSERT RoomEvent (CLEANING_STARTED, related_event_id → queued)
//     4. Audit
//
//   action='COMPLETE':
//     1. Lock event (FOR UPDATE)
//     2. ถ้า event เป็น CLEANING_QUEUED → ตรวจว่ามี STARTED แล้ว
//        ถ้า event เป็น CLEANING_STARTED → ใช้ related_event_id หา QUEUED
//     3. INSERT RoomEvent (CLEANING_COMPLETED)
//     4. ★ ตรวจว่าห้องมี active closure หรือไม่:
//        - ถ้ามี closure → เปลี่ยนเป็น OUT_OF_SERVICE
//        - ถ้าไม่มี → เปลี่ยนเป็น AVAILABLE
//     5. อัปเดต Room (status + version) + Audit
// Pattern: Event Chain — QUEUED → STARTED → COMPLETED
// BR: ทำเสร็จแล้ว ถ้ามี closure อยู่ห้องไม่กลับเป็น AVAILABLE
//
// ── Method: reportDamage(roomId, { notes, photoReference }, principal)
// รายงานความเสียหาย
// ขั้นตอน (ใน transaction):
//   1. Lock Room (FOR UPDATE)
//   2. INSERT RoomEvent (DAMAGE_REPORTED + photo_reference)
//   3. อัปเดต Room status_version + Audit
// ไม่เปลี่ยน room_status (แค่บันทึกไว้)
//
// ── Method: photo(eventId) ──────────────────────────────────────────
// ดึง photo_reference ของ damage event
//
// ── Method: listDamages(roomId) ─────────────────────────────────────
// ดึงรายงานความเสียหายทั้งหมดของห้อง (DAMAGE_*)
// JOIN เพื่อดูว่า reviewed แล้วหรือยัง, resolved แล้วหรือยัง
//
// ── Method: damageDecision(eventId, action, body, principal) ────────
// ตัดสินใจเรื่อง damage
// action='REVIEW':
//   INSERT DAMAGE_REVIEWED (related → REPORTED)
//   ต้องเป็น DAMAGE_REPORTED ที่ยังไม่ reviewed
// action='RESOLVE':
//   INSERT DAMAGE_RESOLVED (related → REVIEWED)
//   ★ ต้อง reviewed ก่อน (ห้ามข้าม REVIEWED ไป RESOLVED)
// Pattern: Sequential chain — REPORTED → REVIEWED → RESOLVED
//
// ── Method: closeRoom(roomId, { from, to, reason }, principal) ──────
// ปิดห้อง (เช่น ซ่อมบำรุง)
// ขั้นตอน (ใน transaction):
//   1. Lock Room (FOR UPDATE)
//   2. INSERT RoomEvent (ROOM_CLOSED + effective_from, effective_to)
//   3. ถ้า from ≤ วันนี้ (ปิดทันที):
//      → เปลี่ยน room_status = OUT_OF_SERVICE
//   4. อัปเดต Room version + Audit
// BR: ปิดห้องในอนาคตได้ (ตั้ง effective_from เป็นวันข้างหน้า)
//
// ── Method: reopen(eventId, principal) ───────────────────────────────
// เปิดห้องที่ปิดอยู่
// ขั้นตอน (ใน transaction):
//   1. Lock closure event (FOR UPDATE) + ตรวจเป็น ROOM_CLOSED
//   2. ตรวจว่ายังไม่เคย reopen (ป้องกันซ้ำ)
//   3. INSERT RoomEvent (ROOM_REOPENED, related → CLOSED)
//   4. ★ กำหนดสถานะใหม่:
//      - ตรวจว่ามี closure อื่นที่ยัง active อยู่ไหม
//        (ACTIVE_CLOSURE_COUNT SQL fragment)
//      - ตรวจว่ามี cleaning ที่ยังไม่เสร็จไหม
//      - ถ้ามี closure อื่น → OUT_OF_SERVICE
//      - ถ้ามี cleaning ค้าง → NEEDS_CLEANING
//      - ถ้าไม่มีทั้งสอง → AVAILABLE
//   5. อัปเดต Room status + Audit
// Pattern: Chain close → Determine new status from remaining events
// BR: เปิดห้อง 1 closure ไม่ได้แปลว่าห้องพร้อม (อาจมี closure อื่น)
//
// ── Method: history(roomId, page, limit) ────────────────────────────
// ดึงประวัติเหตุการณ์ทั้งหมดของห้อง (paginated)
// JOIN Employee เพื่อแสดงชื่อผู้ทำ
// ORDER BY DESC (ใหม่สุดก่อน)
//
// ── ACTIVE_CLOSURE_COUNT ────────────────────────────────────────────
// SQL fragment ที่ใช้ซ้ำ — นับ closure ที่ยัง active:
// = ROOM_CLOSED ที่:
//   1. ไม่มี ROOM_REOPENED ชี้กลับ (ยังไม่เปิด)
//   2. effective_from ≤ วันนี้ (เริ่มแล้ว)
//   3. effective_to > วันนี้ OR effective_to IS NULL (ยังไม่หมดอายุ)
// ใช้ใน cleaning(COMPLETE) และ reopen()
//
// ── Helper Functions ────────────────────────────────────────────────
// lockEvent(conn, id): ล็อค RoomEvent + ตรวจว่ามีอยู่
// lockRoom(conn, id): ล็อค Room (FOR UPDATE)
// ensureVersion(conn, roomId): ตรวจ+อัปเดต status_version
// updateRoom(conn, roomId, status): อัปเดต room_status + version
// audit(conn, roomId, action, before, after, principal): เขียน AuditLog
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - RoomEvent Chain: เหตุการณ์เชื่อมกันผ่าน related_event_id
// - Sequential validation: ต้องผ่านขั้นตอนก่อนหน้า (QUEUED→STARTED→COMPLETED)
// - Active closure counting: นับ closure ที่ยังมีผลเพื่อกำหนดสถานะ
// - Optimistic concurrency: status_version ป้องกัน lost update
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ทำความสะอาดห้อง / รายงานความเสียหาย / ปิด-เปิดห้อง
// BR: Cleaning ต้องผ่าน QUEUED → STARTED → COMPLETED ตามลำดับ
// BR: Damage ต้อง REVIEWED ก่อน RESOLVED
// BR: เปิดห้องแล้ว ถ้ามี closure อื่น ยังเป็น OUT_OF_SERVICE
// BR: ทำความสะอาดเสร็จ ถ้ามี closure ไม่กลับเป็น AVAILABLE
// Entity: RoomEvent, Room
// Table: RoomEvent, Room, Employee, AuditLog
//

// SQL สำหรับงานแม่บ้าน ความเสียหาย และปิดห้อง โดยเก็บเหตุการณ์ต่อเนื่องใน RoomEvent
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";

export class RoomOperationsRepository {
  constructor(pool) { this.pool = pool; }

  async listCleaning() {
    const [rows] = await this.pool.execute(`SELECT queued.room_event_id AS id, queued.room_id AS roomId,
      r.room_code AS roomCode, rt.type_name AS roomTypeName, queued.status, queued.created_at AS queuedAt,
      started.started_at AS startedAt
      FROM RoomEvent queued JOIN Room r ON r.room_id = queued.room_id JOIN RoomType rt ON rt.room_type_id = r.room_type_id
      LEFT JOIN RoomEvent started ON started.related_event_id = queued.room_event_id AND started.event_type = 'CLEANING_STARTED'
      WHERE queued.event_type = 'CLEANING_QUEUED' AND NOT EXISTS
        (SELECT 1 FROM RoomEvent done WHERE done.related_event_id = queued.room_event_id AND done.event_type = 'CLEANING_COMPLETED')
      ORDER BY queued.created_at, queued.room_event_id`);
    return rows.map(eventRecord);
  }

  async cleaning(eventId, action, employeeId) {
    return this.#transaction(async (connection) => {
      const queued = await lockEvent(connection, eventId, "CLEANING_QUEUED"); const room = await lockRoom(connection, queued.roomId);
      const [related] = await connection.execute("SELECT room_event_id AS id, event_type AS eventType FROM RoomEvent WHERE related_event_id = ? FOR UPDATE", [eventId]);
      const started = related.find(({ eventType }) => eventType === "CLEANING_STARTED"); const completed = related.find(({ eventType }) => eventType === "CLEANING_COMPLETED");
      if (action === "START") {
        if (completed) throw new ApiError(409, "CLEANING_ALREADY_COMPLETED", "Cleaning was already completed");
        if (started) return { id: Number(started.id), queueId: eventId, roomId: queued.roomId, status: "STARTED" };
        const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, booking_room_id, event_type, status, employee_id, related_event_id, started_at) VALUES (?, ?, 'CLEANING_STARTED', 'STARTED', ?, ?, CURRENT_TIMESTAMP)", [queued.roomId, queued.bookingRoomId, employeeId, eventId]);
        await connection.execute("UPDATE RoomEvent SET status = 'STARTED', started_at = CURRENT_TIMESTAMP WHERE room_event_id = ?", [eventId]);
        const response = { id: Number(result.insertId), queueId: eventId, roomId: queued.roomId, status: "STARTED" };
        await audit(connection, "RoomEvent", response.id, "CLEANING_STARTED", employeeId, null, response); return response;
      }
      if (!started) throw new ApiError(409, "CLEANING_NOT_STARTED", "Cleaning must be started first");
      if (completed) return { id: Number(completed.id), queueId: eventId, roomId: queued.roomId, status: "COMPLETED", roomStatus: room.status };
      const [[closure]] = await connection.execute(`${ACTIVE_CLOSURE_COUNT}`, [queued.roomId]);
      const roomStatus = Number(closure.count) > 0 ? "OUT_OF_SERVICE" : "AVAILABLE";
      const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, booking_room_id, event_type, status, employee_id, related_event_id, started_at, completed_at) VALUES (?, ?, 'CLEANING_COMPLETED', 'COMPLETED', ?, ?, (SELECT started_at FROM RoomEvent s WHERE s.room_event_id = ?), CURRENT_TIMESTAMP)", [queued.roomId, queued.bookingRoomId, employeeId, eventId, started.id]);
      await connection.execute("UPDATE RoomEvent SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE room_event_id IN (?, ?)", [eventId, started.id]);
      await updateRoom(connection, queued.roomId, roomStatus, employeeId, "Cleaning completed");
      const response = { id: Number(result.insertId), queueId: eventId, roomId: queued.roomId, status: "COMPLETED", roomStatus };
      await audit(connection, "RoomEvent", response.id, "CLEANING_COMPLETED", employeeId, null, response); return response;
    });
  }

  async reportDamage(roomId, input, photoReference, employeeId) {
    return this.#transaction(async (connection) => {
      const room = await lockRoom(connection, roomId); ensureVersion(room, input.expectedVersion);
      const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, event_type, status, employee_id, item, description, photo_reference) VALUES (?, 'DAMAGE_REPORTED', 'REPORTED', ?, ?, ?, ?)", [roomId, employeeId, input.item, input.description, photoReference]);
      await connection.execute("UPDATE Room SET status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [employeeId, `Damage reported: ${input.item}`, roomId]);
      const response = { id: Number(result.insertId), roomId, item: input.item, description: input.description, photoReference, status: "REPORTED" };
      await audit(connection, "RoomEvent", response.id, "DAMAGE_REPORTED", employeeId, null, response); return response;
    });
  }

  async photo(eventId) { const [rows] = await this.pool.execute("SELECT photo_reference AS photo FROM RoomEvent WHERE room_event_id = ? AND event_type = 'DAMAGE_REPORTED'", [eventId]); return rows[0]?.photo ?? null; }
  async listDamages() { const [rows] = await this.pool.execute(`SELECT report.room_event_id AS id, report.room_id AS roomId, r.room_code AS roomCode,
    report.item, report.description, report.photo_reference AS photoReference, report.status, report.created_at AS reportedAt,
    EXISTS(SELECT 1 FROM RoomEvent e WHERE e.related_event_id = report.room_event_id AND e.event_type = 'DAMAGE_REVIEWED') AS reviewed,
    EXISTS(SELECT 1 FROM RoomEvent e WHERE e.related_event_id = report.room_event_id AND e.event_type = 'DAMAGE_RESOLVED') AS resolved
    FROM RoomEvent report JOIN Room r ON r.room_id = report.room_id WHERE report.event_type = 'DAMAGE_REPORTED' ORDER BY report.created_at DESC`); return rows.map((row) => ({ ...eventRecord(row), reviewed: Boolean(row.reviewed), resolved: Boolean(row.resolved) })); }

  async damageDecision(eventId, eventType, input, employeeId) {
    return this.#transaction(async (connection) => {
      const report = await lockEvent(connection, eventId, "DAMAGE_REPORTED");
      const required = eventType === "DAMAGE_RESOLVED" ? "DAMAGE_REVIEWED" : null;
      const [existing] = await connection.execute("SELECT room_event_id AS id, event_type AS eventType FROM RoomEvent WHERE related_event_id = ? FOR UPDATE", [eventId]);
      if (existing.some(({ eventType: type }) => type === eventType)) throw new ApiError(409, "DAMAGE_ALREADY_DECIDED", "Damage action was already recorded");
      if (required && !existing.some(({ eventType: type }) => type === required)) throw new ApiError(409, "DAMAGE_NOT_REVIEWED", "Damage must be reviewed first");
      const status = eventType === "DAMAGE_REVIEWED" ? "REVIEWED" : "RESOLVED";
      const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, event_type, status, employee_id, related_event_id, reason) VALUES (?, ?, ?, ?, ?, ?)", [report.roomId, eventType, status, employeeId, eventId, input.reason]);
      await connection.execute("UPDATE RoomEvent SET status = ? WHERE room_event_id = ?", [status, eventId]);
      const response = { id: Number(result.insertId), reportId: eventId, roomId: report.roomId, status, reason: input.reason };
      await audit(connection, "RoomEvent", response.id, eventType, employeeId, null, response); return response;
    });
  }

  async closeRoom(roomId, input, employeeId) {
    return this.#transaction(async (connection) => {
      const room = await lockRoom(connection, roomId); ensureVersion(room, input.expectedVersion);
      if (room.status === "OCCUPIED") throw new ApiError(409, "OCCUPIED_ROOM_CANNOT_CLOSE", "Occupied room cannot be closed");
      const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, event_type, status, employee_id, reason, effective_from, effective_to) VALUES (?, 'ROOM_CLOSED', 'ACTIVE', ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)", [roomId, employeeId, input.reason, input.effectiveFrom, input.effectiveTo]);
      const effectiveNow = !input.effectiveFrom || (new Date(input.effectiveFrom).valueOf() <= Date.now() && (!input.effectiveTo || new Date(input.effectiveTo).valueOf() > Date.now()));
      await connection.execute("UPDATE Room SET current_status = ?, status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [effectiveNow ? "OUT_OF_SERVICE" : room.status, employeeId, input.reason, roomId]);
      const response = { id: Number(result.insertId), roomId, status: "ACTIVE", roomStatus: effectiveNow ? "OUT_OF_SERVICE" : room.status, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, reason: input.reason };
      await audit(connection, "RoomEvent", response.id, "ROOM_CLOSED", employeeId, null, response); return response;
    });
  }

  async reopen(eventId, input, employeeId) {
    return this.#transaction(async (connection) => {
      const closure = await lockEvent(connection, eventId, "ROOM_CLOSED"); const room = await lockRoom(connection, closure.roomId); ensureVersion(room, input.expectedVersion);
      const [existing] = await connection.execute("SELECT room_event_id AS id FROM RoomEvent WHERE related_event_id = ? AND event_type = 'ROOM_REOPENED' FOR UPDATE", [eventId]);
      if (existing[0]) throw new ApiError(409, "ROOM_CLOSURE_REOPENED", "Room closure was already reopened");
      const [[otherClosures]] = await connection.execute(`${ACTIVE_CLOSURE_COUNT} AND close_event.room_event_id <> ?`, [closure.roomId, eventId]);
      const [[openCleaning]] = await connection.execute(`SELECT COUNT(*) AS count FROM RoomEvent queued WHERE queued.room_id = ? AND queued.event_type = 'CLEANING_QUEUED' AND NOT EXISTS (SELECT 1 FROM RoomEvent done WHERE done.related_event_id = queued.room_event_id AND done.event_type = 'CLEANING_COMPLETED')`, [closure.roomId]);
      const roomStatus = Number(otherClosures.count) > 0 ? "OUT_OF_SERVICE" : Number(openCleaning.count) > 0 ? "NEEDS_CLEANING" : "AVAILABLE";
      const [result] = await connection.execute("INSERT INTO RoomEvent (room_id, event_type, status, employee_id, related_event_id, reason, effective_from) VALUES (?, 'ROOM_REOPENED', 'ACTIVE', ?, ?, ?, CURRENT_TIMESTAMP)", [closure.roomId, employeeId, eventId, input.reason]);
      await connection.execute("UPDATE RoomEvent SET status = 'REOPENED' WHERE room_event_id = ?", [eventId]);
      await updateRoom(connection, closure.roomId, roomStatus, employeeId, input.reason);
      const response = { id: Number(result.insertId), closureId: eventId, roomId: closure.roomId, roomStatus, reason: input.reason };
      await audit(connection, "RoomEvent", response.id, "ROOM_REOPENED", employeeId, null, response); return response;
    });
  }

  async history(roomId, { page, limit }) {
    const [[room]] = await this.pool.execute("SELECT room_id AS id FROM Room WHERE room_id = ?", [roomId]); if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");
    const [[count]] = await this.pool.execute("SELECT COUNT(*) AS total FROM RoomEvent WHERE room_id = ?", [roomId]);
    const [rows] = await this.pool.execute(`SELECT room_event_id AS id, event_type AS eventType, status, employee_id AS employeeId,
      related_event_id AS relatedEventId, item, description, photo_reference AS photoReference, reason,
      started_at AS startedAt, completed_at AS completedAt, effective_from AS effectiveFrom,
      effective_to AS effectiveTo, created_at AS createdAt FROM RoomEvent WHERE room_id = ?
      ORDER BY created_at DESC, room_event_id DESC LIMIT ? OFFSET ?`, [roomId, limit, (page - 1) * limit]);
    return { data: rows.map(eventRecord), meta: { page, limit, total: Number(count.total) } };
  }

  async #transaction(work) { const connection = await this.pool.getConnection(); try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; } catch (error) { await connection.rollback(); if (["ER_LOCK_DEADLOCK","ER_LOCK_WAIT_TIMEOUT"].includes(error?.code)) throw new ApiError(409, "ROOM_OPERATION_CONFLICT", "Room was changed by another request"); throw error; } finally { connection.release(); } }
}

const ACTIVE_CLOSURE_COUNT = `SELECT COUNT(*) AS count FROM RoomEvent close_event WHERE close_event.room_id = ? AND close_event.event_type = 'ROOM_CLOSED'
  AND COALESCE(close_event.effective_from, close_event.created_at) <= CURRENT_TIMESTAMP
  AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > CURRENT_TIMESTAMP
  AND NOT EXISTS (SELECT 1 FROM RoomEvent reopen WHERE reopen.related_event_id = close_event.room_event_id AND reopen.event_type = 'ROOM_REOPENED' AND COALESCE(reopen.effective_from, reopen.created_at) <= CURRENT_TIMESTAMP)`;
async function lockEvent(connection, id, type) { const [rows] = await connection.execute("SELECT room_event_id AS id, room_id AS roomId, booking_room_id AS bookingRoomId, event_type AS eventType, status FROM RoomEvent WHERE room_event_id = ? AND event_type = ? FOR UPDATE", [id,type]); if (!rows[0]) throw new ApiError(404, "ROOM_EVENT_NOT_FOUND", "Room event was not found"); return eventRecord(rows[0]); }
async function lockRoom(connection,id) { const [rows] = await connection.execute("SELECT room_id AS id, room_code AS code, current_status AS status, status_version AS statusVersion FROM Room WHERE room_id = ? FOR UPDATE", [id]); if (!rows[0]) throw new ApiError(404,"ROOM_NOT_FOUND","Room was not found"); return { ...rows[0], id:Number(rows[0].id), statusVersion:Number(rows[0].statusVersion) }; }
function ensureVersion(room, expected) { if (room.statusVersion !== expected) throw new ApiError(409,"ROOM_VERSION_CONFLICT","Room was changed by another request"); }
async function updateRoom(connection,id,status,employeeId,reason) { await connection.execute("UPDATE Room SET current_status = ?, status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [status,employeeId,reason,id]); }
async function audit(connection,entityType,entityId,action,employeeId,before,after) { await writeAudit(connection,{ entityType,entityId,action,actor:{type:"employee",id:employeeId},before,after }); }
function eventRecord(row) { return { ...row, id: Number(row.id), roomId: row.roomId == null ? undefined : Number(row.roomId), bookingRoomId: row.bookingRoomId == null ? null : Number(row.bookingRoomId), employeeId: row.employeeId == null ? null : Number(row.employeeId), relatedEventId: row.relatedEventId == null ? null : Number(row.relatedEventId) }; }
