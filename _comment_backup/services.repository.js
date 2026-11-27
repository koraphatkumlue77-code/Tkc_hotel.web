/**
 * โครงสร้างไฟล์: api/modules/services/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล บริการเสริม
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║           คำอธิบายโมดูล Services Repository (ภาษาไทย)               ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "บริการเสริม" ของโรงแรม เช่น FITNESS, SAUNA, BREAKFAST,
// MINIBAR, LAUNDRY, ROOM_SERVICE ฯลฯ (ไม่รวม TOUR/ATTRACTION)
// ลูกค้าเพิ่มบริการเข้า booking ได้ / พนักงานเพิ่มให้ระหว่างเข้าพักได้
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Service — บริการทั้งหมด
//   - service_id, name, service_kind (FITNESS/SAUNA/BREAKFAST/MINIBAR/...)
//   - base_rate_cents (ราคาต่อหน่วย), charge_unit (PER_NIGHT/PER_USE/...)
//   - schedule_json (ตารางรอบสำหรับ facility services)
//   - capacity (จำนวนคนสูงสุดต่อรอบ — สำหรับ FITNESS/SAUNA)
//   - is_visible, is_active
//
// BookingService — บริการที่ผูกกับ booking
//   - booking_service_id, booking_id, service_id
//   - service_date, quantity, unit_price_cents, total_price_cents
//   - service_status (ACTIVE/CANCELLED), booked_by_type, booked_by_id
//
// FacilityPassUsage — การใช้บัตรผ่านสถานที่ (FITNESS/SAUNA)
//   - pass_id (FK → BookingService), usage_sequence, round_key, used_at
//
// Booking — ตรวจสอบสถานะ + เพิ่มยอดรวม
// BookingRoom — ตรวจว่า booking มีห้องไหน (สำหรับคำนวณวัน)
//
// ══════════════════════════════════════════════════════════════════════
// METHODS
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: list() ──────────────────────────────────────────────────
// ดึงบริการที่ active + visible (ไม่รวม TOUR, ATTRACTION)
// + แปลง schedule_json → object
//
// ── Method: listRounds(serviceId, date) ─────────────────────────────
// สำหรับ facility services (FITNESS/SAUNA) — ดึงรอบของวันนั้น
// คำนวณ: capacity − reserved = remaining (ที่เหลือ)
// reserved = COUNT(BookingService ที่ ACTIVE + ไม่ใช่ PASS_CHARGE)
// คืน: [{ timeFrom, timeTo, capacity, reserved, remaining }]
//
// ── Method: addCustomer(bookingId, serviceId, body, principal) ──────
// ★ ลูกค้าเพิ่มบริการเข้า booking ★
// ขั้นตอน (ใน transaction):
//   1. lockOwnedBooking: ล็อค booking + ตรวจว่าเป็นของลูกค้าคนนี้
//   2. eligibleCustomerService: ตรวจสถานะ booking
//      (CONFIRMED, CHECKED_IN, หรือ LATE_ARRIVAL เท่านั้น)
//   3. createService: สร้าง BookingService (ดูรายละเอียดด้านล่าง)
// Pattern: Lock Own → Validate State → Create Service
//
// ── Method: cancelCustomer(bookingServiceId, principal) ─────────────
// ★ ลูกค้ายกเลิกบริการ ★
// ขั้นตอน (ใน transaction):
//   1. Lock BookingService (FOR UPDATE)
//   2. ตรวจว่าเป็นของ booking ที่ลูกค้าเป็นเจ้าของ
//   3. ตรวจสถานะ booking (CONFIRMED/LATE_ARRIVAL เท่านั้น — ไม่ใช่ CHECKED_IN)
//   4. UPDATE status → CANCELLED
//   5. ลบยอดจาก booking total: booking.total − service.total_price
//   6. เขียน AuditLog
// Pattern: Lock → Validate Owner → Validate State → Cancel → Adjust Total
// BR: ยกเลิกได้เฉพาะก่อน check-in (CONFIRMED/LATE_ARRIVAL)
//
// ── Method: addStaff(bookingId, serviceId, body, principal) ─────────
// ★ พนักงานเพิ่มบริการระหว่างเข้าพัก ★
// ขั้นตอน (ใน transaction):
//   1. lockBooking (ไม่ต้องตรวจ owner — พนักงานทำให้)
//   2. ตรวจสถานะ = CHECKED_IN เท่านั้น
//   3. Idempotency: ตรวจ AuditLog ว่าเคยเพิ่มบริการนี้ให้ booking นี้แล้วหรือยัง
//      (ป้องกัน double-click)
//   4. createService + Audit
// Pattern: Lock → Validate State → Idempotency → Create → Audit
// BR: พนักงานเพิ่มได้เฉพาะ CHECKED_IN
//
// ── Shared Method: createService(...) ───────────────────────────────
// ★ Logic ร่วมสำหรับ addCustomer + addStaff ★
// ขั้นตอน:
//   1. Lock Service (FOR UPDATE) + ตรวจว่ามีอยู่จริง
//   2. ดึง BookingRoom → คำนวณ date range (checkIn → checkOut)
//   3. ตรวจว่า service_date อยู่ใน range
//   4. คำนวณราคา:
//      - BREAKFAST: ใช้ breakfastDailyRate (คำนวณจาก room rate snapshot)
//      - อื่นๆ: quantity × base_rate_cents
//      - ใช้ multiply() ตรวจ overflow (BigInt check)
//   5. ตรวจ duplicate: booking + service + date ซ้ำไหม
//   6. สำหรับ facility services (FITNESS/SAUNA):
//      ตรวจ capacity + สร้าง FacilityPassUsage
//   7. INSERT BookingService
//   8. เพิ่มยอดรวม booking: total + total_price
//   9. เขียน AuditLog
//
// ── Helper: createFacilityPassUsage(...) ─────────────────────────────
// สำหรับ FITNESS/SAUNA ที่มี capacity limit:
//   1. ตรวจ capacity: นับ ACTIVE bookings ในรอบนั้น
//   2. ถ้าเต็ม → 409 error
//   3. สร้าง PASS_CHARGE entries (BookingService + FacilityPassUsage)
//      ด้วย usage_sequence ที่เพิ่มขึ้นเรื่อยๆ
//
// ── Other Helpers ───────────────────────────────────────────────────
// lockOwnedBooking: ล็อค booking + ตรวจว่าเป็นของลูกค้าคนนี้
// lockBooking: ล็อค booking (ไม่ตรวจ owner)
// addBookingAmount: เพิ่ม/ลดยอดรวมของ booking
// multiply(a, b): คูณ 2 ค่าด้วย BigInt ตรวจ overflow
// eligibleCustomerService: ตรวจสถานะ booking ที่ลูกค้าเพิ่มบริการได้
// parseSchedule: แปลง schedule_json string → object
// normalizeTime: ปรับรูปแบบเวลา HH:mm → consistent format
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - lockOwnedBooking: ล็อค + ตรวจ ownership ในที่เดียว
// - Idempotency via AuditLog: ตรวจ audit ว่าเคยทำแล้วหรือยัง
// - Price snapshot: ราคา "ถ่ายภาพ" ตอนสร้าง ไม่เปลี่ยนตามราคาปัจจุบัน
// - BigInt overflow check: multiply() ใช้ BigInt ป้องกัน integer overflow
// - Capacity check: ตรวจจำนวนคนในรอบก่อนอนุญาต
// - Booking total adjustment: เพิ่ม/ลดยอดรวมทุกครั้งที่เพิ่ม/ยกเลิกบริการ
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: เพิ่มบริการเสริม (ลูกค้า/พนักงาน) / ยกเลิกบริการ / ดูรอบบริการ
// BR: ลูกค้าเพิ่มได้เมื่อ CONFIRMED/CHECKED_IN/LATE_ARRIVAL
// BR: ลูกค้ายกเลิกได้เฉพาะ CONFIRMED/LATE_ARRIVAL (ก่อน check-in)
// BR: พนักงานเพิ่มได้เฉพาะ CHECKED_IN
// BR: วันที่บริการต้องอยู่ในช่วง checkIn-checkOut
// BR: Facility services มี capacity limit ต่อรอบ
// BR: ราคา BREAKFAST คำนวณจาก room rate snapshot
// Entity: Service, BookingService, FacilityPassUsage, Booking, BookingRoom
// Table: Service, BookingService, FacilityPassUsage, Booking,
//        BookingRoom, Room, AuditLog
//

// SQL สำหรับ Service, BookingService และ ServiceUsage รวมเพิ่ม/ยกเลิกบริการในใบจอง
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";
import { centsToDecimal, decimalToCents } from "../bookings/money.js";

export class ServicesRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async list() {
    const [rows] = await this.pool.execute(`
      SELECT service_id AS id, name, service_kind AS serviceKind, description,
             image_reference AS imageReference, schedule_json AS schedule,
             charge_unit AS chargeUnit, CAST(default_rate AS CHAR) AS defaultRate,
             included_in_room AS includedInRoom
      FROM Service
      WHERE active = TRUE AND visible = TRUE
        AND service_kind NOT IN ('TOUR', 'ATTRACTION')
      ORDER BY service_id
    `);
    return rows.map((row) => ({ ...row, id: Number(row.id), includedInRoom: Boolean(row.includedInRoom) }));
  }

  async listRounds(serviceId, bookingRoomId, date, customerId) {
    const [bookingRows] = await this.pool.execute(`
      SELECT b.status, b.hold_expires_at AS holdExpiresAt,
             DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut
      FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id
      WHERE br.booking_room_id = ? AND b.customer_id = ?
      LIMIT 1
    `, [bookingRoomId, customerId]);
    const booking = bookingRows[0];
    if (!booking) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");
    if (!eligibleCustomerService(booking)) {
      throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Booking cannot add a service");
    }
    if (date < booking.checkIn || date >= booking.checkOut) {
      throw new ApiError(400, "SERVICE_DATE_INVALID", "Service date must be inside the stay");
    }
    const [serviceRows] = await this.pool.execute(`
      SELECT service_id AS id, schedule_json AS schedule
      FROM Service
      WHERE service_id = ? AND active = TRUE AND visible = TRUE
        AND service_kind IN ('FITNESS', 'SAUNA')
      LIMIT 1
    `, [serviceId]);
    const service = serviceRows[0];
    if (!service) throw new ApiError(404, "SERVICE_NOT_FOUND", "Service was not found");
    const schedule = parseSchedule(service.schedule);
    const [reservedRows] = await this.pool.execute(`
      SELECT TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,
             SUM(su.quantity) AS reserved
      FROM ServiceUsage su
      JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id
      JOIN Booking b ON b.booking_id = bs.booking_id
      WHERE bs.service_id = ? AND bs.status = 'SELECTED'
        AND su.usage_date = ? AND su.status = 'ACTIVE'
        AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
          OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN'))
      GROUP BY su.start_time
    `, [serviceId, date]);
    const reservedByTime = new Map(reservedRows.map((row) => [row.startTime, Number(row.reserved)]));
    return schedule.times.map((value) => {
      const startTime = normalizeTime(value);
      const reserved = reservedByTime.get(startTime) || 0;
      const capacity = Number.isSafeInteger(schedule.capacity) ? schedule.capacity : null;
      return {
        startTime, capacity, reserved,
        remaining: capacity == null ? null : Math.max(0, capacity - reserved)
      };
    });
  }

  async addCustomer(bookingId, customerId, input) {
    return this.#transaction(async (connection) => {
      const booking = await lockOwnedBooking(connection, bookingId, customerId);
      if (!eligibleCustomerService(booking)) {
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Services can only be added during an active booking or stay");
      }
      const result = await createService(connection, booking, input, null);
      await addBookingAmount(connection, bookingId, result.amountCents);
      await writeAudit(connection, {
        entityType: "BookingService", entityId: result.data.id,
        action: "BOOKING_SERVICE_ADDED", actor: { type: "customer", id: customerId },
        after: result.data
      });
      return result.data;
    });
  }

  async cancelCustomer(bookingId, bookingServiceId, customerId) {
    return this.#transaction(async (connection) => {
      const booking = await lockOwnedBooking(connection, bookingId, customerId);
      if (!["CONFIRMED", "LATE_ARRIVAL"].includes(booking.status)) {
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Service can no longer be cancelled");
      }
      const [rows] = await connection.execute(`
        SELECT bs.booking_service_id AS id, bs.status,
               COALESCE(SUM(su.unit_price_snapshot * su.quantity), 0) AS amount
        FROM BookingService bs
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id
        WHERE bs.booking_service_id = ? AND bs.booking_id = ?
        GROUP BY bs.booking_service_id, bs.status FOR UPDATE
      `, [bookingServiceId, bookingId]);
      const service = rows[0];
      if (!service) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "Booking service was not found");
      const amountCents = decimalToCents(String(service.amount));
      if (service.status === "CANCELLED") {
        return { id: bookingServiceId, bookingId, status: "CANCELLED", amount: centsToDecimal(amountCents) };
      }
      if (service.status !== "SELECTED") {
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Service can no longer be cancelled");
      }
      await connection.execute("UPDATE BookingService SET status = 'CANCELLED' WHERE booking_service_id = ?", [bookingServiceId]);
      await connection.execute("UPDATE ServiceUsage SET status = 'CANCELLED' WHERE booking_service_id = ?", [bookingServiceId]);
      await addBookingAmount(connection, bookingId, -amountCents);
      const response = { id: bookingServiceId, bookingId, status: "CANCELLED", amount: centsToDecimal(amountCents) };
      await writeAudit(connection, {
        entityType: "BookingService", entityId: bookingServiceId,
        action: "BOOKING_SERVICE_CANCELLED", actor: { type: "customer", id: customerId },
        before: { status: service.status }, after: response
      });
      return response;
    });
  }

  async addStaff(bookingId, employeeId, input) {
    return this.#transaction(async (connection) => {
      const [replayRows] = await connection.execute(`
        SELECT after_data AS resultData
        FROM AuditLog
        WHERE entity_type = 'BookingServiceRequest'
          AND action = 'STAFF_SERVICE_ADDED'
          AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.idempotencyKey')) = ?
        ORDER BY audit_log_id DESC LIMIT 1 FOR UPDATE
      `, [input.idempotencyKey]);
      if (replayRows[0]) {
        let stored;
        try { stored = typeof replayRows[0].resultData === "string"
          ? JSON.parse(replayRows[0].resultData) : replayRows[0].resultData; } catch { stored = null; }
        if (!stored || stored.bookingId !== bookingId
            || stored.input?.serviceId !== input.serviceId
            || stored.input?.bookingRoomId !== input.bookingRoomId
            || stored.input?.quantity !== input.quantity
            || stored.input?.usageDate !== input.usageDate
            || stored.input?.startTime !== input.startTime
            || stored.input?.method !== input.method) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different input");
        }
        return { data: stored.data, replayed: true };
      }
      const booking = await lockBooking(connection, bookingId);
      if (booking.status !== "CHECKED_IN") {
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Staff paid services require a checked-in booking");
      }
      const result = await createService(connection, booking, input, employeeId);
      await addBookingAmount(connection, bookingId, result.amountCents);
      const data = result.data;
      await writeAudit(connection, {
        entityType: "BookingServiceRequest", entityId: data.id,
        action: "STAFF_SERVICE_ADDED", actor: { type: "employee", id: employeeId },
        after: { idempotencyKey: input.idempotencyKey, bookingId, input, data }
      });
      return { data, replayed: false };
    });
  }

  async #transaction(work) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      if (error?.code === "ER_DUP_ENTRY") {
        throw new ApiError(409, "SERVICE_CONFLICT", "Service request conflicts with an existing record");
      }
      throw error;
    } finally {
      connection.release();
    }
  }
}

async function lockOwnedBooking(connection, bookingId, customerId) {
  const booking = await lockBooking(connection, bookingId, " AND customer_id = ?", [customerId]);
  if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
  return booking;
}

async function lockBooking(connection, bookingId, extra = "", values = []) {
  const [rows] = await connection.execute(`
    SELECT booking_id AS id, customer_id AS customerId, status, hold_expires_at AS holdExpiresAt,
           DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,
           DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut
    FROM Booking WHERE booking_id = ?${extra} FOR UPDATE
  `, [bookingId, ...values]);
  if (!rows[0] && !extra) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
  return rows[0] ? { ...rows[0], id: Number(rows[0].id), customerId: Number(rows[0].customerId) } : null;
}

async function createService(connection, booking, input, employeeId) {
  const [roomRows] = await connection.execute(`
    SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId, br.guest_count AS guestCount,
           CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastRate
    FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id = br.room_type_id
    WHERE br.booking_room_id = ? AND br.booking_id = ? FOR UPDATE
  `, [input.bookingRoomId, booking.id]);
  const bookingRoom = roomRows[0];
  if (!bookingRoom) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");
  const [serviceRows] = await connection.execute(`
    SELECT service_id AS id, name, service_kind AS serviceKind, charge_unit AS chargeUnit,
           CAST(default_rate AS CHAR) AS defaultRate, included_in_room AS includedInRoom,
           schedule_json AS schedule
    FROM Service WHERE service_id = ? AND active = TRUE FOR UPDATE
  `, [input.serviceId]);
  const service = serviceRows[0];
  if (!service || ["TOUR", "ATTRACTION"].includes(service.serviceKind)) {
    throw new ApiError(404, "SERVICE_NOT_FOUND", "Service was not found");
  }
  if (employeeId == null) {
    if (!input.usageDate || !input.startTime) {
      throw new ApiError(400, "SERVICE_ROUND_INVALID", "Service date and round are required");
    }
    const schedule = parseSchedule(service.schedule);
    if (!schedule.times.map(normalizeTime).includes(input.startTime)) {
      throw new ApiError(400, "SERVICE_ROUND_INVALID", "Service round is not available");
    }
    if (input.quantity > Number(bookingRoom.guestCount)) {
      throw new ApiError(400, "SERVICE_PARTY_TOO_LARGE", "Party exceeds the booked guest count");
    }
    if (Number.isSafeInteger(schedule.capacity)) {
      const [[usage]] = await connection.execute(`
        SELECT COALESCE(SUM(su.quantity), 0) AS reserved
        FROM ServiceUsage su
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id
        JOIN Booking b ON b.booking_id = bs.booking_id
        WHERE bs.service_id = ? AND bs.status = 'SELECTED'
          AND su.usage_date = ? AND su.start_time = ? AND su.status = 'ACTIVE'
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
            OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN'))
      `, [input.serviceId, input.usageDate, input.startTime]);
      if (Number(usage.reserved) + input.quantity > schedule.capacity) {
        throw new ApiError(409, "SERVICE_CAPACITY_FULL", "Service round has insufficient capacity");
      }
    }
  }
  if (["PER_ROOM_PER_STAY", "PER_ROOM_PER_DAY", "INCLUDED"].includes(service.chargeUnit)
      && input.quantity !== 1) {
    throw new ApiError(400, "SERVICE_QUANTITY_INVALID", "This service is charged once per room selection");
  }
  if (service.serviceKind === "BREAKFAST") {
    if (!input.usageDate || input.usageDate < booking.checkIn || input.usageDate >= booking.checkOut) {
      throw new ApiError(400, "SERVICE_DATE_INVALID", "Breakfast date must be inside the stay");
    }
  } else if (input.usageDate && (input.usageDate < booking.checkIn || input.usageDate >= booking.checkOut)) {
    throw new ApiError(400, "SERVICE_DATE_INVALID", "Service date must be inside the stay");
  }
  const [[duplicate]] = await connection.execute(`
    SELECT COUNT(*) AS count
    FROM BookingService bs JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id
    WHERE bs.booking_id = ? AND bs.service_id = ? AND bs.status = 'SELECTED'
      AND su.booking_room_id = ? AND su.status = 'ACTIVE'
      AND (su.usage_date <=> ?) AND (su.start_time <=> ?)
  `, [booking.id, input.serviceId, input.bookingRoomId, input.usageDate, input.startTime]);
  if (Number(duplicate.count) > 0) {
    throw new ApiError(409, "BOOKING_SERVICE_DUPLICATE", "Service is already selected for this room and date");
  }
  const unitPrice = service.serviceKind === "BREAKFAST" ? bookingRoom.breakfastRate : service.defaultRate;
  if (["FITNESS", "SAUNA"].includes(service.serviceKind)) {
    return createFacilityPassUsage(connection, booking, bookingRoom, service, input, employeeId, unitPrice);
  }
  const amountCents = multiply(decimalToCents(unitPrice), input.quantity);
  const [bookingService] = await connection.execute(`
    INSERT INTO BookingService (booking_id, service_id, added_by, status)
    VALUES (?, ?, ?, 'SELECTED')
  `, [booking.id, input.serviceId, employeeId]);
  const [usage] = await connection.execute(`
    INSERT INTO ServiceUsage
      (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)
    VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')
  `, [bookingService.insertId, input.bookingRoomId, input.usageDate, input.startTime, unitPrice, input.quantity]);
  return {
    amountCents,
    data: {
      id: Number(bookingService.insertId), usageId: Number(usage.insertId), bookingId: booking.id,
      serviceId: Number(service.id), serviceName: service.name, serviceKind: service.serviceKind,
      bookingRoomId: input.bookingRoomId, usageDate: input.usageDate,
      startTime: input.startTime, quantity: input.quantity,
      unitPrice, amount: centsToDecimal(amountCents), status: "SELECTED"
    }
  };
}

async function addBookingAmount(connection, bookingId, amountCents) {
  const amount = centsToDecimal(Math.abs(amountCents));
  const operator = amountCents >= 0 ? "+" : "-";
  await connection.execute(`
    UPDATE Booking
    SET service_subtotal_snapshot = service_subtotal_snapshot ${operator} ?,
        total_snapshot = total_snapshot ${operator} ?
    WHERE booking_id = ?
  `, [amount, amount, bookingId]);
}

function multiply(cents, quantity) {
  const value = BigInt(cents) * BigInt(quantity);
  if (value > 999999999999n) throw new ApiError(400, "SERVICE_AMOUNT_TOO_LARGE", "Service amount is too large");
  return Number(value);
}

function eligibleCustomerService(booking) {
  return (booking.status === "PENDING_PAYMENT"
      && new Date(booking.holdExpiresAt).valueOf() > Date.now())
    || ["CONFIRMED", "LATE_ARRIVAL", "CHECKED_IN"].includes(booking.status);
}

async function createFacilityPassUsage(connection, booking, bookingRoom, service, input, employeeId, unitPrice) {
  const [selected] = await connection.execute(`
    SELECT DISTINCT bs.booking_service_id AS id
    FROM BookingService bs
    JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id
    WHERE bs.booking_id = ? AND bs.service_id = ? AND bs.status = 'SELECTED'
      AND su.booking_room_id = ?
    ORDER BY bs.booking_service_id FOR UPDATE
  `, [booking.id, input.serviceId, input.bookingRoomId]);
  let bookingServiceId = selected[0] ? Number(selected[0].id) : null;
  const ids = selected.map(({ id }) => Number(id));
  let passQuantity = 0;
  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    const [[entitlement]] = await connection.execute(`
      SELECT COALESCE(SUM(CASE
        WHEN status = 'PASS_CHARGE' THEN quantity
        WHEN status = 'ACTIVE' AND unit_price_snapshot > 0 THEN quantity
        ELSE 0 END), 0) AS quantity
      FROM ServiceUsage WHERE booking_service_id IN (${placeholders})
    `, ids);
    passQuantity = Number(entitlement.quantity);
  } else {
    const [created] = await connection.execute(`
      INSERT INTO BookingService (booking_id, service_id, added_by, status)
      VALUES (?, ?, ?, 'SELECTED')
    `, [booking.id, input.serviceId, employeeId]);
    bookingServiceId = Number(created.insertId);
  }
  const upgradeQuantity = Math.max(0, input.quantity - passQuantity);
  const amountCents = multiply(decimalToCents(unitPrice), upgradeQuantity);
  if (upgradeQuantity > 0) {
    await connection.execute(`
      INSERT INTO ServiceUsage
        (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)
      VALUES (?, ?, NULL, NULL, ?, ?, 'PASS_CHARGE')
    `, [bookingServiceId, input.bookingRoomId, unitPrice, upgradeQuantity]);
  }
  const [usage] = await connection.execute(`
    INSERT INTO ServiceUsage
      (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)
    VALUES (?, ?, ?, ?, 0, ?, 'ACTIVE')
  `, [bookingServiceId, input.bookingRoomId, input.usageDate, input.startTime, input.quantity]);
  const finalPassQuantity = Math.max(passQuantity, input.quantity);
  return {
    amountCents,
    data: {
      id: bookingServiceId, usageId: Number(usage.insertId), bookingId: booking.id,
      serviceId: Number(service.id), serviceName: service.name, serviceKind: service.serviceKind,
      bookingRoomId: input.bookingRoomId, usageDate: input.usageDate,
      startTime: input.startTime, quantity: input.quantity, passQuantity: finalPassQuantity,
      unitPrice, amount: centsToDecimal(amountCents), status: "SELECTED"
    }
  };
}

function parseSchedule(value) {
  const schedule = typeof value === "string" ? JSON.parse(value) : value;
  if (!schedule || !Array.isArray(schedule.times)) {
    throw new ApiError(409, "SERVICE_SCHEDULE_INVALID", "Service schedule is not configured");
  }
  return schedule;
}

function normalizeTime(value) {
  const text = String(value);
  return text.length === 5 ? `${text}:00` : text;
}
