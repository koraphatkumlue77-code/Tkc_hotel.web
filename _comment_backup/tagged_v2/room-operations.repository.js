import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog

export class RoomOperationsRepository {  // คลาสจัดการงานห้องพัก: ทำความสะอาด แจ้งของเสีย ปิด/เปิดห้อง (ตาราง RoomEvent และ Room)
  constructor(pool) { this.pool = pool; }  // รับ connection pool แล้วเก็บไว้

  async listCleaning() {  // ดึงคิวทำความสะอาดที่ยังไม่เสร็จ (ให้แม่บ้านดู)
    const [rows] = await this.pool.execute(`/* [REQ-10 / BR-5, BR-65] */SELECT queued.room_event_id AS id, queued.room_id AS roomId,  -- เลือกรหัสคิวและรหัสห้อง
      r.room_code AS roomCode, rt.type_name AS roomTypeName, queued.status, queued.created_at AS queuedAt,  -- เลขห้อง ชื่อประเภทห้อง สถานะ และเวลาที่เข้าคิว
      started.started_at AS startedAt  -- เวลาที่เริ่มทำความสะอาด
      FROM RoomEvent queued JOIN Room r ON r.room_id = queued.room_id JOIN RoomType rt ON rt.room_type_id = r.room_type_id  -- จาก RoomEvent (คิว) เชื่อม Room และ RoomType
      LEFT JOIN RoomEvent started ON started.related_event_id = queued.room_event_id AND started.event_type = 'CLEANING_STARTED'  -- LEFT JOIN หาเหตุการณ์เริ่มทำความสะอาดของคิวนี้ (ถ้ามี)
      WHERE queued.event_type = 'CLEANING_QUEUED' AND NOT EXISTS  -- เฉพาะเหตุการณ์ CLEANING_QUEUED ที่ยังไม่มี
        (SELECT 1 FROM RoomEvent done WHERE done.related_event_id = queued.room_event_id AND done.event_type = 'CLEANING_COMPLETED')  -- เหตุการณ์ CLEANING_COMPLETED ตามมา (ยังไม่เสร็จ)
      ORDER BY queued.created_at, queued.room_event_id`);  // เรียงตามเวลาที่เข้าคิว
    return rows.map(eventRecord);  // แปลงแต่ละแถวแล้วส่งกลับ
  }  // จบ method listCleaning

  async cleaning(eventId, action, employeeId) {  // เริ่ม (START) หรือจบ (COMPLETE) การทำความสะอาด
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const queued = await lockEvent(connection, eventId, "CLEANING_QUEUED"); const room = await lockRoom(connection, queued.roomId);  // ล็อกคิวทำความสะอาด และล็อกห้องที่เกี่ยวข้อง
      const [related] = await connection.execute("/* [REQ-10 / BR-65] */ SELECT room_event_id AS id, event_type AS eventType FROM RoomEvent WHERE related_event_id = ? FOR UPDATE", [eventId]);  // ดึงเหตุการณ์ที่ต่อจากคิวนี้ (เริ่ม/เสร็จ) และล็อกไว้
      const started = related.find(({ eventType }) => eventType === "CLEANING_STARTED"); const completed = related.find(({ eventType }) => eventType === "CLEANING_COMPLETED");  // หาว่ามีเหตุการณ์ เริ่ม และ เสร็จ แล้วหรือยัง
      if (action === "START") {  // กรณีกดเริ่มทำความสะอาด
        if (completed) throw new ApiError(409, "CLEANING_ALREADY_COMPLETED", "Cleaning was already completed");  // ถ้าทำเสร็จไปแล้ว → 409
        if (started) return { id: Number(started.id), queueId: eventId, roomId: queued.roomId, status: "STARTED" };  // ถ้าเริ่มไปแล้ว ส่งข้อมูลเดิมกลับ (ไม่สร้างซ้ำ)
        const [result] = await connection.execute("/* [REQ-10 / BR-65, BR-22] */ INSERT INTO RoomEvent (room_id, booking_room_id, event_type, status, employee_id, related_event_id, started_at) VALUES (?, ?, 'CLEANING_STARTED', 'STARTED', ?, ?, CURRENT_TIMESTAMP)", [queued.roomId, queued.bookingRoomId, employeeId, eventId]);  // เพิ่มเหตุการณ์ CLEANING_STARTED อ้างอิงคิว พร้อมเวลาเริ่ม
        await connection.execute("/* [REQ-10 / BR-65] */ UPDATE RoomEvent SET status = 'STARTED', started_at = CURRENT_TIMESTAMP WHERE room_event_id = ?", [eventId]);  // อัปเดตสถานะคิวเป็น STARTED
        const response = { id: Number(result.insertId), queueId: eventId, roomId: queued.roomId, status: "STARTED" };  // ข้อมูลผลลัพธ์
        await audit(connection, "RoomEvent", response.id, "CLEANING_STARTED", employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
      }  // จบกรณี START
      if (!started) throw new ApiError(409, "CLEANING_NOT_STARTED", "Cleaning must be started first");  // กรณีกดเสร็จ: ต้องเริ่มก่อน ไม่งั้น 409
      if (completed) return { id: Number(completed.id), queueId: eventId, roomId: queued.roomId, status: "COMPLETED", roomStatus: room.status };  // ถ้าเสร็จไปแล้ว ส่งข้อมูลเดิมกลับ
      const [[closure]] = await connection.execute(`/* [REQ-10 / BR-5, BR-67] */${ACTIVE_CLOSURE_COUNT}`, [queued.roomId]);  // นับว่าห้องนี้มีการปิดห้องที่ยังมีผลอยู่หรือไม่
      const roomStatus = Number(closure.count) > 0 ? "OUT_OF_SERVICE" : "AVAILABLE";  // ถ้ามีการปิดห้อง → OUT_OF_SERVICE ไม่งั้น → AVAILABLE (พร้อมขาย)
      const [result] = await connection.execute("/* [REQ-10 / BR-5, BR-65, BR-22] */ INSERT INTO RoomEvent (room_id, booking_room_id, event_type, status, employee_id, related_event_id, started_at, completed_at) VALUES (?, ?, 'CLEANING_COMPLETED', 'COMPLETED', ?, ?, (SELECT started_at FROM RoomEvent s WHERE s.room_event_id = ?), CURRENT_TIMESTAMP)", [queued.roomId, queued.bookingRoomId, employeeId, eventId, started.id]);  // เพิ่มเหตุการณ์ CLEANING_COMPLETED โดยใช้เวลาเริ่มจากเหตุการณ์เริ่ม
      await connection.execute("/* [REQ-10 / BR-65] */ UPDATE RoomEvent SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE room_event_id IN (?, ?)", [eventId, started.id]);  // อัปเดตทั้งคิวและเหตุการณ์เริ่มเป็น COMPLETED
      await updateRoom(connection, queued.roomId, roomStatus, employeeId, "Cleaning completed");  // เปลี่ยนสถานะห้องตามที่คำนวณไว้
      const response = { id: Number(result.insertId), queueId: eventId, roomId: queued.roomId, status: "COMPLETED", roomStatus };  // ข้อมูลผลลัพธ์
      await audit(connection, "RoomEvent", response.id, "CLEANING_COMPLETED", employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
    });  // จบ transaction
  }  // จบ method cleaning

  async reportDamage(roomId, input, photoReference, employeeId) {  // แจ้งของเสียหายในห้อง (พร้อมรูป)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const room = await lockRoom(connection, roomId); ensureVersion(room, input.expectedVersion);  // ล็อกห้อง และตรวจเวอร์ชันสถานะ (กันคนแก้พร้อมกัน)
      const [result] = await connection.execute("/* [REQ-10 / BR-66, BR-22] */ INSERT INTO RoomEvent (room_id, event_type, status, employee_id, item, description, photo_reference) VALUES (?, 'DAMAGE_REPORTED', 'REPORTED', ?, ?, ?, ?)", [roomId, employeeId, input.item, input.description, photoReference]);  // เพิ่มเหตุการณ์ DAMAGE_REPORTED พร้อมของที่เสีย รายละเอียด และรูป
      await connection.execute("/* [REQ-10 / BR-4, BR-66] */ UPDATE Room SET status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [employeeId, `Damage reported: ${input.item}`, roomId]);  // เพิ่มเวอร์ชันสถานะห้องและบันทึกเหตุผลว่ามีการแจ้งของเสีย
      const response = { id: Number(result.insertId), roomId, item: input.item, description: input.description, photoReference, status: "REPORTED" };  // ข้อมูลผลลัพธ์
      await audit(connection, "RoomEvent", response.id, "DAMAGE_REPORTED", employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
    });  // จบ transaction
  }  // จบ method reportDamage

  async photo(eventId) { const [rows] = await this.pool.execute("/* [REQ-10 / BR-66] */ SELECT photo_reference AS photo FROM RoomEvent WHERE room_event_id = ? AND event_type = 'DAMAGE_REPORTED'", [eventId]); return rows[0]?.photo ?? null; }  // ดึงรูปของรายงานของเสียตามรหัส (ไม่เจอได้ null)
  async listDamages() { const [rows] = await this.pool.execute(`/* [REQ-10 / BR-66] */SELECT report.room_event_id AS id, report.room_id AS roomId, r.room_code AS roomCode,  -- ดึงรายการแจ้งของเสียทั้งหมด: รหัส ห้อง เลขห้อง
    report.item, report.description, report.photo_reference AS photoReference, report.status, report.created_at AS reportedAt,  -- ของที่เสีย รายละเอียด รูป สถานะ เวลาแจ้ง
    EXISTS(SELECT 1 FROM RoomEvent e WHERE e.related_event_id = report.room_event_id AND e.event_type = 'DAMAGE_REVIEWED') AS reviewed,  -- ตรวจสอบแล้วหรือยัง (มีเหตุการณ์ DAMAGE_REVIEWED)
    EXISTS(SELECT 1 FROM RoomEvent e WHERE e.related_event_id = report.room_event_id AND e.event_type = 'DAMAGE_RESOLVED') AS resolved  -- แก้ไขแล้วหรือยัง (มีเหตุการณ์ DAMAGE_RESOLVED)
    FROM RoomEvent report JOIN Room r ON r.room_id = report.room_id WHERE report.event_type = 'DAMAGE_REPORTED' ORDER BY report.created_at DESC`); return rows.map((row) => ({ ...eventRecord(row), reviewed: Boolean(row.reviewed), resolved: Boolean(row.resolved) })); }  // เชื่อมกับ Room เรียงใหม่สุดก่อน แล้วแปลง reviewed/resolved เป็น true/false

  async damageDecision(eventId, eventType, input, employeeId) {  // ตัดสินรายงานของเสีย (ตรวจสอบ หรือ แก้ไขแล้ว)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const report = await lockEvent(connection, eventId, "DAMAGE_REPORTED");  // ล็อกรายงานของเสีย
      const required = eventType === "DAMAGE_RESOLVED" ? "DAMAGE_REVIEWED" : null;  // ถ้าจะทำเป็น แก้ไขแล้ว ต้องผ่านการตรวจสอบก่อน
      const [existing] = await connection.execute("/* [REQ-10 / BR-66] */ SELECT room_event_id AS id, event_type AS eventType FROM RoomEvent WHERE related_event_id = ? FOR UPDATE", [eventId]);  // ดึงเหตุการณ์ที่ต่อจากรายงานนี้และล็อก
      if (existing.some(({ eventType: type }) => type === eventType)) throw new ApiError(409, "DAMAGE_ALREADY_DECIDED", "Damage action was already recorded");  // ถ้าเคยบันทึกขั้นนี้แล้ว → 409
      if (required && !existing.some(({ eventType: type }) => type === required)) throw new ApiError(409, "DAMAGE_NOT_REVIEWED", "Damage must be reviewed first");  // ยังไม่ผ่านขั้นที่ต้องทำก่อน → 409
      const status = eventType === "DAMAGE_REVIEWED" ? "REVIEWED" : "RESOLVED";  // สถานะใหม่: REVIEWED หรือ RESOLVED
      const [result] = await connection.execute("/* [REQ-10 / BR-66, BR-22] */ INSERT INTO RoomEvent (room_id, event_type, status, employee_id, related_event_id, reason) VALUES (?, ?, ?, ?, ?, ?)", [report.roomId, eventType, status, employeeId, eventId, input.reason]);  // เพิ่มเหตุการณ์การตัดสินพร้อมเหตุผล
      await connection.execute("/* [REQ-10 / BR-66] */ UPDATE RoomEvent SET status = ? WHERE room_event_id = ?", [status, eventId]);  // อัปเดตสถานะของรายงานต้นทาง
      const response = { id: Number(result.insertId), reportId: eventId, roomId: report.roomId, status, reason: input.reason };  // ข้อมูลผลลัพธ์
      await audit(connection, "RoomEvent", response.id, eventType, employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
    });  // จบ transaction
  }  // จบ method damageDecision

  async closeRoom(roomId, input, employeeId) {  // ปิดห้อง (งดขาย เช่น ซ่อมแซม)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const room = await lockRoom(connection, roomId); ensureVersion(room, input.expectedVersion);  // ล็อกห้องและตรวจเวอร์ชันสถานะ
      if (room.status === "OCCUPIED") throw new ApiError(409, "OCCUPIED_ROOM_CANNOT_CLOSE", "Occupied room cannot be closed");  // ห้องที่มีแขกพักอยู่ปิดไม่ได้ → 409
      const [result] = await connection.execute("/* [REQ-10 / BR-67, BR-22] */ INSERT INTO RoomEvent (room_id, event_type, status, employee_id, reason, effective_from, effective_to) VALUES (?, 'ROOM_CLOSED', 'ACTIVE', ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)", [roomId, employeeId, input.reason, input.effectiveFrom, input.effectiveTo]);  // เพิ่มเหตุการณ์ ROOM_CLOSED พร้อมเหตุผลและช่วงเวลา (ไม่ระบุเริ่ม = ตอนนี้)
      const effectiveNow = !input.effectiveFrom || (new Date(input.effectiveFrom).valueOf() <= Date.now() && (!input.effectiveTo || new Date(input.effectiveTo).valueOf() > Date.now()));  // ตรวจว่าการปิดมีผลทันทีหรือไม่ (ตอนนี้อยู่ในช่วงเวลาที่ปิด)
      await connection.execute("/* [REQ-10 / BR-4, BR-67] */ UPDATE Room SET current_status = ?, status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [effectiveNow ? "OUT_OF_SERVICE" : room.status, employeeId, input.reason, roomId]);  // ถ้ามีผลทันทีเปลี่ยนห้องเป็น OUT_OF_SERVICE ไม่งั้นคงสถานะเดิม และเพิ่มเวอร์ชัน
      const response = { id: Number(result.insertId), roomId, status: "ACTIVE", roomStatus: effectiveNow ? "OUT_OF_SERVICE" : room.status, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, reason: input.reason };  // ข้อมูลผลลัพธ์
      await audit(connection, "RoomEvent", response.id, "ROOM_CLOSED", employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
    });  // จบ transaction
  }  // จบ method closeRoom

  async reopen(eventId, input, employeeId) {  // เปิดห้องที่เคยปิดกลับมาใช้
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const closure = await lockEvent(connection, eventId, "ROOM_CLOSED"); const room = await lockRoom(connection, closure.roomId); ensureVersion(room, input.expectedVersion);  // ล็อกเหตุการณ์ปิดห้อง ล็อกห้อง และตรวจเวอร์ชัน
      const [existing] = await connection.execute("/* [REQ-10 / BR-68] */ SELECT room_event_id AS id FROM RoomEvent WHERE related_event_id = ? AND event_type = 'ROOM_REOPENED' FOR UPDATE", [eventId]);  // ตรวจว่าเคยเปิดคืนไปแล้วหรือยัง
      if (existing[0]) throw new ApiError(409, "ROOM_CLOSURE_REOPENED", "Room closure was already reopened");  // เปิดไปแล้ว → 409
      const [[otherClosures]] = await connection.execute(`/* [REQ-10 / BR-67, BR-68] */${ACTIVE_CLOSURE_COUNT} AND close_event.room_event_id <> ?`, [closure.roomId, eventId]);  // นับการปิดห้องอื่นที่ยังมีผล (ไม่นับรายการนี้)
      const [[openCleaning]] = await connection.execute(`/* [REQ-10 / BR-5, BR-68] */SELECT COUNT(*) AS count FROM RoomEvent queued WHERE queued.room_id = ? AND queued.event_type = 'CLEANING_QUEUED' AND NOT EXISTS (SELECT 1 FROM RoomEvent done WHERE done.related_event_id = queued.room_event_id AND done.event_type = 'CLEANING_COMPLETED')`, [closure.roomId]);  // นับคิวทำความสะอาดที่ยังไม่เสร็จของห้องนี้
      const roomStatus = Number(otherClosures.count) > 0 ? "OUT_OF_SERVICE" : Number(openCleaning.count) > 0 ? "NEEDS_CLEANING" : "AVAILABLE";  // สถานะใหม่: ยังมีการปิดอื่น → OUT_OF_SERVICE, มีคิวทำความสะอาด → NEEDS_CLEANING, ไม่งั้น → AVAILABLE
      const [result] = await connection.execute("/* [REQ-10 / BR-68, BR-22] */ INSERT INTO RoomEvent (room_id, event_type, status, employee_id, related_event_id, reason, effective_from) VALUES (?, 'ROOM_REOPENED', 'ACTIVE', ?, ?, ?, CURRENT_TIMESTAMP)", [closure.roomId, employeeId, eventId, input.reason]);  // เพิ่มเหตุการณ์ ROOM_REOPENED อ้างอิงการปิด
      await connection.execute("/* [REQ-10 / BR-68] */ UPDATE RoomEvent SET status = 'REOPENED' WHERE room_event_id = ?", [eventId]);  // เปลี่ยนสถานะเหตุการณ์ปิดเป็น REOPENED
      await updateRoom(connection, closure.roomId, roomStatus, employeeId, input.reason);  // เปลี่ยนสถานะห้อง
      const response = { id: Number(result.insertId), closureId: eventId, roomId: closure.roomId, roomStatus, reason: input.reason };  // ข้อมูลผลลัพธ์
      await audit(connection, "RoomEvent", response.id, "ROOM_REOPENED", employeeId, null, response); return response;  // บันทึก Audit แล้วส่งผลกลับ
    });  // จบ transaction
  }  // จบ method reopen

  async history(roomId, { page, limit }) {  // ประวัติเหตุการณ์ทั้งหมดของห้อง แบบแบ่งหน้า
    const [[room]] = await this.pool.execute("/* [REQ-10 / BR-69] */ SELECT room_id AS id FROM Room WHERE room_id = ?", [roomId]); if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");  // ตรวจว่าห้องมีอยู่จริง ไม่งั้น 404
    const [[count]] = await this.pool.execute("/* [REQ-10 / BR-69] */ SELECT COUNT(*) AS total FROM RoomEvent WHERE room_id = ?", [roomId]);  // นับจำนวนเหตุการณ์ของห้องนี้
    const [rows] = await this.pool.execute(`/* [REQ-10 / BR-69] */SELECT room_event_id AS id, event_type AS eventType, status, employee_id AS employeeId,  -- ดึงเหตุการณ์: รหัส ประเภท สถานะ พนักงาน
      related_event_id AS relatedEventId, item, description, photo_reference AS photoReference, reason,  -- เหตุการณ์ที่อ้างอิง ของ รายละเอียด รูป เหตุผล
      started_at AS startedAt, completed_at AS completedAt, effective_from AS effectiveFrom,  -- เวลาเริ่ม เวลาเสร็จ ช่วงมีผล
      effective_to AS effectiveTo, created_at AS createdAt FROM RoomEvent WHERE room_id = ?  -- และเวลาสร้าง ของห้องนี้
      ORDER BY created_at DESC, room_event_id DESC LIMIT ? OFFSET ?`, [roomId, limit, (page - 1) * limit]);  // เรียงใหม่สุดก่อนและแบ่งหน้า
    return { data: rows.map(eventRecord), meta: { page, limit, total: Number(count.total) } };  // แปลงข้อมูลแล้วส่งพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method history

  async #transaction(work) { const connection = await this.pool.getConnection(); try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; } catch (error) { await connection.rollback(); if (["ER_LOCK_DEADLOCK","ER_LOCK_WAIT_TIMEOUT"].includes(error?.code)) throw new ApiError(409, "ROOM_OPERATION_CONFLICT", "Room was changed by another request"); throw error; } finally { connection.release(); } }  // ตัวช่วย transaction: เริ่ม → ทำงาน → commit, ถ้า error → rollback (deadlock/รอล็อกนาน → 409) และคืน connection เสมอ
}  // จบคลาส RoomOperationsRepository

const ACTIVE_CLOSURE_COUNT = `SELECT COUNT(*) AS count FROM RoomEvent close_event WHERE close_event.room_id = ? AND close_event.event_type = 'ROOM_CLOSED'  -- SQL นับการปิดห้องที่ยังมีผล: เหตุการณ์ ROOM_CLOSED ของห้องนี้
  AND COALESCE(close_event.effective_from, close_event.created_at) <= CURRENT_TIMESTAMP  -- ที่เริ่มมีผลแล้ว
  AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > CURRENT_TIMESTAMP  -- และยังไม่หมดเวลา (ไม่ระบุวันสิ้นสุด = ปิดไม่มีกำหนด)
  AND NOT EXISTS (SELECT 1 FROM RoomEvent reopen WHERE reopen.related_event_id = close_event.room_event_id AND reopen.event_type = 'ROOM_REOPENED' AND COALESCE(reopen.effective_from, reopen.created_at) <= CURRENT_TIMESTAMP)`;  // และยังไม่ถูกเปิดคืน
async function lockEvent(connection, id, type) { const [rows] = await connection.execute("/* [REQ-10 / BR-65, BR-66, BR-67, BR-68] */ SELECT room_event_id AS id, room_id AS roomId, booking_room_id AS bookingRoomId, event_type AS eventType, status FROM RoomEvent WHERE room_event_id = ? AND event_type = ? FOR UPDATE", [id,type]); if (!rows[0]) throw new ApiError(404, "ROOM_EVENT_NOT_FOUND", "Room event was not found"); return eventRecord(rows[0]); }  // อ่านเหตุการณ์ตามรหัสและประเภทพร้อมล็อก ไม่เจอ → 404
async function lockRoom(connection,id) { const [rows] = await connection.execute("/* [REQ-01 / BR-4] */ SELECT room_id AS id, room_code AS code, current_status AS status, status_version AS statusVersion FROM Room WHERE room_id = ? FOR UPDATE", [id]); if (!rows[0]) throw new ApiError(404,"ROOM_NOT_FOUND","Room was not found"); return { ...rows[0], id:Number(rows[0].id), statusVersion:Number(rows[0].statusVersion) }; }  // อ่านห้องพร้อมล็อก ไม่เจอ → 404 แล้วแปลงรหัส/เวอร์ชันเป็น number
function ensureVersion(room, expected) { if (room.statusVersion !== expected) throw new ApiError(409,"ROOM_VERSION_CONFLICT","Room was changed by another request"); }  // ตรวจว่าเวอร์ชันสถานะห้องตรงกับที่ผู้ใช้เห็น ไม่ตรง → 409 (มีคนแก้ก่อน)
async function updateRoom(connection,id,status,employeeId,reason) { await connection.execute("/* [REQ-01 / BR-4, BR-22] */ UPDATE Room SET current_status = ?, status_version = status_version + 1, status_changed_at = CURRENT_TIMESTAMP, status_changed_by = ?, status_reason = ? WHERE room_id = ?", [status,employeeId,reason,id]); }  // เปลี่ยนสถานะห้อง เพิ่มเวอร์ชัน และบันทึกผู้เปลี่ยนพร้อมเหตุผล
async function audit(connection,entityType,entityId,action,employeeId,before,after) { await writeAudit(connection,{ entityType,entityId,action,actor:{type:"employee",id:employeeId},before,after }); }  // ตัวย่อสำหรับบันทึก Audit โดยพนักงาน
function eventRecord(row) { return { ...row, id: Number(row.id), roomId: row.roomId == null ? undefined : Number(row.roomId), bookingRoomId: row.bookingRoomId == null ? null : Number(row.bookingRoomId), employeeId: row.employeeId == null ? null : Number(row.employeeId), relatedEventId: row.relatedEventId == null ? null : Number(row.relatedEventId) }; }  // แปลงแถวเหตุการณ์ (รหัสต่างๆ เป็น number หรือ null)
