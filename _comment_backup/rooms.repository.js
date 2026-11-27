/**
 * โครงสร้างไฟล์: api/modules/rooms/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล แคตตาล็อกและห้องว่าง
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║             คำอธิบายโมดูล Rooms Repository (ภาษาไทย)                ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "ห้องพัก" ทั้งหมด — ทั้งด้านลูกค้า (ค้นหาห้องว่าง)
// และด้านพนักงาน (จัดการห้อง, ประเภทห้อง, สถานะห้อง)
// มีทั้ง read operations และ write operations ที่ซับซ้อน
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// RoomType — ประเภทห้อง (Deluxe, Suite, Standard ฯลฯ)
//   - room_type_id, name, description, base_price_cents, max_occupancy
//   - image_reference, is_active
//
// Room — ห้องพักแต่ละห้อง
//   - room_id, room_type_id (FK), room_number (UNIQUE)
//   - floor, room_status (AVAILABLE/OCCUPIED/NEEDS_CLEANING/OUT_OF_SERVICE)
//   - status_version (optimistic concurrency), is_active
//
// RoomAssignment — การจับคู่ห้องกับ booking room
//   - room_id, booking_room_id, effective_from, effective_to
//
// RoomEvent — เหตุการณ์ของห้อง (ทำความสะอาด, ปิดซ่อม ฯลฯ)
//   - event_type: ROOM_CLOSED, ROOM_REOPENED, CLEANING_QUEUED, 
//                 CLEANING_STARTED, CLEANING_COMPLETED
//   - related_event_id: เชื่อมโยงเหตุการณ์ที่เกี่ยวข้อง
//
// ── สถานะห้อง (Room Status Flow) ────────────────────────────────────
// AVAILABLE → OCCUPIED (check-in) → NEEDS_CLEANING (check-out)
//          → AVAILABLE (cleaning complete)
// ทุกสถานะสามารถ → OUT_OF_SERVICE (ปิดซ่อม)
// OUT_OF_SERVICE → AVAILABLE/NEEDS_CLEANING (เปิดใช้ใหม่)
//
// ══════════════════════════════════════════════════════════════════════
// METHODS
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: listRoomTypes() ─────────────────────────────────────────
// ดึงประเภทห้องที่ active + COUNT จำนวนห้องในแต่ละประเภท
// GROUP BY room_type_id → { ...roomType, totalRooms }
//
// ── Method: findAvailability({ checkIn, checkOut, guests }) ─────────
// ★ Query ที่ซับซ้อนที่สุด ★ — ค้นหาห้องว่างตามช่วงเวลา
// ขั้นตอน:
//   1. ดึง RoomType ที่ active + max_occupancy >= guests
//   2. สำหรับแต่ละ RoomType, นับห้องว่าง:
//      totalRooms − reservedRooms − blockedRooms = availableRooms
//
//   reservedRooms = ห้องที่มี RoomAssignment ทับช่วงเวลา
//     (WHERE effective_from < checkOut AND 
//      (effective_to IS NULL OR effective_to > checkIn))
//
//   blockedRooms = UNION ของ:
//     a) closedRooms: ห้องที่มี ROOM_CLOSED event ที่ยังไม่ REOPENED
//        และช่วงเวลาปิดทับกับช่วงจอง
//     b) cleaningRooms: ห้องที่มี CLEANING_QUEUED แต่ยังไม่ COMPLETED
//
//   3. คืน: [{ roomType, totalRooms, reservedRooms, availableRooms }]
// Pattern: LEFT JOIN subqueries + UNION for blocked rooms
//
// ── Method: listStaffRooms(filters) ─────────────────────────────────
// ดึงรายการห้องสำหรับพนักงาน (กรองตาม status, floor, roomTypeId)
// JOIN Room → RoomType + COUNT active assignments
//
// ── Method: summarizeStaffRooms() ───────────────────────────────────
// สรุปจำนวนห้องแยกตามสถานะ (GROUP BY room_status)
//
// ── Method: findStaffRoomById(roomId) ───────────────────────────────
// ดึงข้อมูลห้องเดียว พร้อม current assignment + booking info
//
// ── Method: updateRoomStatus(roomId, { status, statusVersion }) ─────
// เปลี่ยนสถานะห้อง (เช่น NEEDS_CLEANING → AVAILABLE)
// ขั้นตอน (ใน transaction):
//   1. Lock room (FOR UPDATE)
//   2. ตรวจ statusVersion (Optimistic Concurrency):
//      ถ้า version ที่ส่งมา ≠ version ในDB → 409 Conflict
//      (แปลว่ามีคนอื่นเปลี่ยนสถานะไปแล้ว ตั้งแต่เราอ่านล่าสุด)
//   3. ตรวจ isRoomTransitionAllowed(actorRole, from, to):
//      ใช้ policy.js ตรวจว่า role นี้มีสิทธิ์เปลี่ยนสถานะนี้ไหม
//   4. UPDATE room_status + status_version + 1
//   5. เขียน AuditLog
// Pattern: Lock → Version Check → Policy Check → Update → Audit
// BR: Optimistic Concurrency ป้องกัน lost update
// BR: Role-based transition: แม่บ้านเปลี่ยนบางสถานะได้ แต่ไม่ทั้งหมด
//
// ── Method: createRoomType(data) ────────────────────────────────────
// สร้างประเภทห้องใหม่ (ใน #catalogTransaction)
// จับ ER_DUP_ENTRY สำหรับชื่อซ้ำ, ER_NO_REFERENCED_ROW สำหรับ FK error
//
// ── Method: updateRoomType(id, data) ────────────────────────────────
// แก้ไขประเภทห้อง (ใน #catalogTransaction)
// Lock FOR UPDATE → Dynamic SET → Audit
//
// ── Method: createRoom(data) ────────────────────────────────────────
// สร้างห้องใหม่ (ใน #catalogTransaction)
// จับ ER_DUP_ENTRY สำหรับ room_number ซ้ำ
//
// ── Method: updateRoomCatalog(roomId, data) ──────────────────────────
// แก้ไขห้อง (เปลี่ยนประเภท, ชั้น ฯลฯ)
// ⚠️ ถ้าเปลี่ยน room_type_id: ต้องตรวจว่าไม่มี active assignment
//    (ห้ามเปลี่ยนประเภทห้องขณะมีคนพัก)
// Lock FOR UPDATE → Check Conflicts → Dynamic SET → Audit
//
// ── Private Helpers ─────────────────────────────────────────────────
// #roomTypeById(conn, id): ดึง RoomType + lock optional
// #roomById(conn, id, lock): ดึง Room + lock optional (FOR UPDATE)
// #auditCatalog(conn, entity, id, action, before, after, principal):
//   เขียน audit สำหรับ catalog changes
// #catalogTransaction(work): transaction wrapper + จับ ER_DUP_ENTRY 
//   และ ER_NO_REFERENCED_ROW_2
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Optimistic Concurrency (statusVersion): ป้องกัน lost update
// - Role-based transition policy: ใช้ policy.js ตรวจสิทธิ์
// - Complex availability query: LEFT JOIN + UNION subqueries
// - #catalogTransaction: shared transaction + error handling
// - FOR UPDATE locking: ล็อค row ก่อนแก้ไข
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: ค้นหาห้องว่าง / จัดการห้องและประเภทห้อง / เปลี่ยนสถานะห้อง
// BR: ห้ามเปลี่ยนสถานะข้ามขั้น (ต้องตาม transition flow)
// BR: ห้ามเปลี่ยนประเภทห้องขณะมีคนพัก
// BR: Optimistic concurrency ป้องกันการแก้ไขพร้อมกัน
// BR: สิทธิ์เปลี่ยนสถานะขึ้นกับ role ของพนักงาน
// Entity: Room, RoomType, RoomAssignment, RoomEvent
// Table: Room, RoomType, RoomAssignment, RoomEvent, AuditLog
//

// SQL สำหรับ RoomType/Room, การค้นหาห้องว่าง, เพิ่มประเภทห้อง และทะเบียนห้อง
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";
import { isRoomTransitionAllowed } from "./policy.js";

export class RoomsRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async listRoomTypes() {
    const [rows] = await this.pool.query(`
      SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,
             CAST(rt.price_per_night AS CHAR) AS pricePerNight,
             CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,
             COUNT(r.room_id) AS totalRooms
      FROM RoomType rt
      LEFT JOIN Room r ON r.room_type_id = rt.room_type_id
      GROUP BY rt.room_type_id, rt.type_name, rt.capacity,
               rt.price_per_night, rt.breakfast_daily_rate
      ORDER BY rt.room_type_id
    `);
    return rows;
  }

  async findAvailability({ checkIn, checkOut, guests }) {
    const [rows] = await this.pool.execute(`
      SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,
             CAST(rt.price_per_night AS CHAR) AS pricePerNight,
             CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,
             COUNT(r.room_id) AS totalRooms,
             COALESCE(reserved.reserved_rooms, 0) AS reservedRooms,
             COALESCE(closed.closed_rooms, 0) AS closedRooms,
             COALESCE(cleaning.cleaning_rooms, 0) AS cleaningRooms,
             COALESCE(blocked.blocked_rooms, 0) AS blockedRooms
      FROM RoomType rt
      JOIN Room r ON r.room_type_id = rt.room_type_id
      LEFT JOIN (
        SELECT br.room_type_id, COUNT(*) AS reserved_rooms
        FROM BookingRoom br
        JOIN Booking b ON b.booking_id = br.booking_id
        WHERE b.check_in_date < ? AND b.check_out_date > ?
          AND (
            (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
            OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')
          )
        GROUP BY br.room_type_id
      ) reserved ON reserved.room_type_id = rt.room_type_id
      LEFT JOIN (
        SELECT room.room_type_id, COUNT(DISTINCT close_event.room_id) AS closed_rooms
        FROM RoomEvent close_event
        JOIN Room room ON room.room_id = close_event.room_id
        WHERE close_event.event_type = 'ROOM_CLOSED'
          AND COALESCE(close_event.effective_from, close_event.created_at) < ?
          AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > ?
          AND NOT EXISTS (
            SELECT 1
            FROM RoomEvent reopen
            WHERE reopen.related_event_id = close_event.room_event_id
              AND reopen.event_type = 'ROOM_REOPENED'
              AND COALESCE(reopen.effective_from, reopen.created_at) <= ?
          )
        GROUP BY room.room_type_id
      ) closed ON closed.room_type_id = rt.room_type_id
      LEFT JOIN (
        SELECT room.room_type_id, COUNT(DISTINCT queued.room_id) AS cleaning_rooms
        FROM RoomEvent queued
        JOIN Room room ON room.room_id = queued.room_id
        WHERE queued.event_type = 'CLEANING_QUEUED'
          AND NOT EXISTS (
            SELECT 1 FROM RoomEvent done
            WHERE done.related_event_id = queued.room_event_id
              AND done.event_type = 'CLEANING_COMPLETED'
          )
        GROUP BY room.room_type_id
      ) cleaning ON cleaning.room_type_id = rt.room_type_id
      LEFT JOIN (
        SELECT blocked_items.room_type_id, COUNT(DISTINCT blocked_items.room_id) AS blocked_rooms
        FROM (
          SELECT room.room_type_id, close_event.room_id
          FROM RoomEvent close_event
          JOIN Room room ON room.room_id = close_event.room_id
          WHERE close_event.event_type = 'ROOM_CLOSED'
            AND COALESCE(close_event.effective_from, close_event.created_at) < ?
            AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > ?
            AND NOT EXISTS (
              SELECT 1 FROM RoomEvent reopen
              WHERE reopen.related_event_id = close_event.room_event_id
                AND reopen.event_type = 'ROOM_REOPENED'
                AND COALESCE(reopen.effective_from, reopen.created_at) <= ?
            )
          UNION
          SELECT room.room_type_id, queued.room_id
          FROM RoomEvent queued
          JOIN Room room ON room.room_id = queued.room_id
          WHERE queued.event_type = 'CLEANING_QUEUED'
            AND NOT EXISTS (
              SELECT 1 FROM RoomEvent done
              WHERE done.related_event_id = queued.room_event_id
                AND done.event_type = 'CLEANING_COMPLETED'
            )
        ) blocked_items
        GROUP BY blocked_items.room_type_id
      ) blocked ON blocked.room_type_id = rt.room_type_id
      WHERE (? IS NULL OR rt.capacity >= ?)
      GROUP BY rt.room_type_id, rt.type_name, rt.capacity, rt.price_per_night,
               rt.breakfast_daily_rate, reserved.reserved_rooms, closed.closed_rooms,
               cleaning.cleaning_rooms, blocked.blocked_rooms
      ORDER BY rt.room_type_id
    `, [checkOut, checkIn, checkOut, checkIn, checkIn,
      checkOut, checkIn, checkIn, guests, guests]);
    return rows;
  }

  async listStaffRooms({ status, roomTypeId, limit, offset }) {
    const conditions = [];
    const values = [];
    if (status) {
      conditions.push("r.current_status = ?");
      values.push(status);
    }
    if (roomTypeId !== null) {
      conditions.push("r.room_type_id = ?");
      values.push(roomTypeId);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    values.push(limit, offset);
    const [rows] = await this.pool.execute(`
      SELECT r.room_id AS id, r.room_code AS code, r.current_status AS status,
             r.status_version AS statusVersion, r.area, r.updated_at AS updatedAt,
             rt.room_type_id AS roomTypeId, rt.type_name AS roomTypeName,
             rt.capacity
      FROM Room r JOIN RoomType rt ON rt.room_type_id = r.room_type_id
      ${where}
      ORDER BY r.room_code LIMIT ? OFFSET ?
    `, values);
    return rows;
  }

  async summarizeStaffRooms({ roomTypeId, today }) {
    const roomTypeClause = roomTypeId === null ? "" : "WHERE room_type_id = ?";
    const roomTypeValues = roomTypeId === null ? [] : [roomTypeId];
    const [[roomCounts]] = await this.pool.execute(`
      SELECT
        COALESCE(SUM(current_status = 'AVAILABLE'), 0) AS available,
        COALESCE(SUM(current_status = 'OCCUPIED'), 0) AS occupied,
        COALESCE(SUM(current_status = 'NEEDS_CLEANING'), 0) AS cleaning,
        COALESCE(SUM(current_status = 'OUT_OF_SERVICE'), 0) AS outOfService
      FROM Room ${roomTypeClause}
    `, roomTypeValues);
    const bookingTypeClause = roomTypeId === null ? "" : "AND br.room_type_id = ?";
    const [[bookingCounts]] = await this.pool.execute(`
      SELECT COUNT(*) AS booked
      FROM BookingRoom br
      JOIN Booking b ON b.booking_id = br.booking_id
      WHERE b.check_in_date <= ? AND b.check_out_date > ?
        AND b.status IN ('CONFIRMED', 'LATE_ARRIVAL')
        ${bookingTypeClause}
    `, [today, today, ...roomTypeValues]);
    const booked = Number(bookingCounts.booked);
    return {
      available: Math.max(0, Number(roomCounts.available) - booked),
      booked,
      occupied: Number(roomCounts.occupied),
      cleaning: Number(roomCounts.cleaning),
      outOfService: Number(roomCounts.outOfService)
    };
  }

  async findStaffRoomById(roomId) {
    const [rows] = await this.pool.execute(`
      SELECT room_id AS id, room_code AS code, current_status AS status,
             status_version AS statusVersion, area
      FROM Room WHERE room_id = ?
    `, [roomId]);
    return rows[0] ?? null;
  }

  async updateRoomStatus({ roomId, status, expectedVersion, reason, actorId, actorRole }) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [beforeRows] = await connection.execute(`
        SELECT room_id AS id, room_code AS code, current_status AS status,
               status_version AS statusVersion, area
        FROM Room WHERE room_id = ? FOR UPDATE
      `, [roomId]);
      const before = beforeRows[0];
      if (!before) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");
      if (Number(before.statusVersion) !== expectedVersion) {
        throw new ApiError(409, "ROOM_VERSION_CONFLICT", "Room was changed by another request");
      }
      if (!isRoomTransitionAllowed(actorRole, before.status, status)) {
        throw new ApiError(403, "ROOM_TRANSITION_FORBIDDEN", "Your role cannot perform this room transition");
      }
      await connection.execute(`
        UPDATE Room
        SET current_status = ?, status_reason = ?, status_changed_by = ?,
            status_changed_at = CURRENT_TIMESTAMP, status_version = status_version + 1
        WHERE room_id = ?
      `, [status, reason, actorId, roomId]);
      const [afterRows] = await connection.execute(`
        SELECT room_id AS id, room_code AS code, current_status AS status,
               status_version AS statusVersion, area, updated_at AS updatedAt
        FROM Room WHERE room_id = ?
      `, [roomId]);
      const after = afterRows[0];
      await writeAudit(connection, {
        entityType: "Room",
        entityId: roomId,
        action: "STATUS_CHANGED",
        actor: { type: "employee", id: actorId },
        before,
        after,
        reason
      });
      await connection.commit();
      return after;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async createRoomType(data, actorId) {
    return this.#catalogTransaction(async (connection) => {
      const [result] = await connection.execute(`
        INSERT INTO RoomType (type_name, capacity, price_per_night, breakfast_daily_rate)
        VALUES (?, ?, ?, ?)
      `, [data.name, data.capacity, data.pricePerNight, data.breakfastDailyRate]);
      const record = await this.#roomTypeById(connection, result.insertId);
      await this.#auditCatalog(connection, "RoomType", result.insertId, "CATALOG_CREATED", actorId, null, record);
      return record;
    });
  }

  async updateRoomType(roomTypeId, data, actorId) {
    return this.#catalogTransaction(async (connection) => {
      const before = await this.#roomTypeById(connection, roomTypeId, true);
      if (!before) throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");
      await connection.execute(`
        UPDATE RoomType SET type_name = ?, capacity = ?, price_per_night = ?, breakfast_daily_rate = ?
        WHERE room_type_id = ?
      `, [data.name, data.capacity, data.pricePerNight, data.breakfastDailyRate, roomTypeId]);
      const after = await this.#roomTypeById(connection, roomTypeId);
      await this.#auditCatalog(connection, "RoomType", roomTypeId, "CATALOG_UPDATED", actorId, before, after);
      return after;
    });
  }

  async createRoom(data, actorId) {
    return this.#catalogTransaction(async (connection) => {
      const [result] = await connection.execute(`
        INSERT INTO Room (room_type_id, room_code, current_status, area)
        VALUES (?, ?, 'AVAILABLE', ?)
      `, [data.roomTypeId, data.code, data.area]);
      const record = await this.#roomById(connection, result.insertId);
      await this.#auditCatalog(connection, "Room", result.insertId, "CATALOG_CREATED", actorId, null, record);
      return record;
    });
  }

  async updateRoomCatalog(roomId, data, actorId) {
    return this.#catalogTransaction(async (connection) => {
      const before = await this.#roomById(connection, roomId, true);
      if (!before) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");
      if (Number(before.statusVersion) !== data.expectedVersion) {
        throw new ApiError(409, "ROOM_VERSION_CONFLICT", "Room was changed by another request");
      }
      if (Number(before.roomTypeId) !== data.roomTypeId) {
        const [assignments] = await connection.execute(`
          SELECT ra.assignment_id
          FROM RoomAssignment ra
          JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id
          JOIN Booking b ON b.booking_id = br.booking_id
          WHERE ra.room_id = ?
            AND br.room_type_id <> ?
            AND (
              (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
              OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','CHECKED_IN','LATE_ARRIVAL')
            )
            AND b.check_out_date >= CURRENT_DATE
          LIMIT 1
          FOR UPDATE
        `, [roomId, data.roomTypeId]);
        if (assignments.length > 0) {
          throw new ApiError(409, "ROOM_TYPE_ASSIGNMENT_CONFLICT", "Room type conflicts with an active assignment");
        }
      }
      await connection.execute(`
        UPDATE Room SET room_type_id = ?, room_code = ?, area = ?, status_version = status_version + 1
        WHERE room_id = ?
      `, [data.roomTypeId, data.code, data.area, roomId]);
      const after = await this.#roomById(connection, roomId);
      await this.#auditCatalog(connection, "Room", roomId, "CATALOG_UPDATED", actorId, before, after);
      return after;
    });
  }

  async #catalogTransaction(work) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "CATALOG_CONFLICT", "Catalog value already exists");
      }
      if (error?.code === "ER_NO_REFERENCED_ROW_2") {
        throw new ApiError(400, "VALIDATION_ERROR", "Referenced room type does not exist");
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async #roomTypeById(executor, id, lock = false) {
    const [rows] = await executor.execute(`
      SELECT room_type_id AS id, type_name AS name, capacity,
             CAST(price_per_night AS CHAR) AS pricePerNight,
             CAST(breakfast_daily_rate AS CHAR) AS breakfastDailyRate
      FROM RoomType WHERE room_type_id = ? ${lock ? "FOR UPDATE" : ""}
    `, [id]);
    return rows[0] ?? null;
  }

  async #roomById(executor, id, lock = false) {
    const [rows] = await executor.execute(`
      SELECT room_id AS id, room_type_id AS roomTypeId, room_code AS code,
             current_status AS status, status_version AS statusVersion, area
      FROM Room WHERE room_id = ? ${lock ? "FOR UPDATE" : ""}
    `, [id]);
    return rows[0] ?? null;
  }

  async #auditCatalog(connection, entityType, entityId, action, actorId, before, after) {
    await writeAudit(connection, {
      entityType,
      entityId,
      action,
      actor: { type: "employee", id: actorId },
      before,
      after
    });
  }
}
