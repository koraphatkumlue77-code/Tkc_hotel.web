/**
 * โครงสร้างไฟล์: api/modules/tours/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล รอบและการจองทัวร์
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║             คำอธิบายโมดูล Tours Repository (ภาษาไทย)                ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้จัดการ "ทัวร์" — รอบทัวร์ (TourRound) + จองทัวร์ (BookingService)
// รองรับ: จองเดี่ยว (add), จองกลุ่ม (addParty), ยกเลิก (cancel)
// ราคาแบบ Progressive: คนที่ 2 จ่ายแพงกว่าคนที่ 1 (sequence × baseRate)
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Service — บริการทัวร์ (service_kind='TOUR')
//   - base_rate_cents, charge_unit='PER_PERSON_PER_ROUND'
//   - schedule_json: ตารางรอบ (เวลาเริ่ม/จบของแต่ละรอบ)
//
// TourRound — รอบทัวร์แต่ละรอบ
//   - tour_round_id, service_id, round_date, time_from, time_to
//   - capacity (จำนวนคนสูงสุด), guide_name (ชื่อไกด์)
//   - is_open (เปิดให้จองหรือไม่)
//
// BookingService — การจองทัวร์ (ผูกกับ booking)
//   - booking_id, service_id, service_date
//   - quantity, unit_price_cents, total_price_cents
//   - participant_code: รหัสผู้เข้าร่วม (WEB-UUID format)
//   - service_status: ACTIVE/CANCELLED
//
// ══════════════════════════════════════════════════════════════════════
// METHODS
// ══════════════════════════════════════════════════════════════════════
//
// ── Method: listRounds(serviceId, date) ─────────────────────────────
// ดึงรอบทัวร์ที่เปิด (is_open=1) พร้อมคำนวณที่นั่งเหลือ
// remainingSeats = capacity − COUNT(ACTIVE BookingService in round)
//
// ── Method: ensureScheduledRounds(serviceId, dateFrom, dateTo) ──────
// สร้างรอบทัวร์อัตโนมัติจาก schedule_json
// ขั้นตอน:
//   1. อ่าน schedule_json ของ Service
//   2. วนแต่ละวันในช่วง dateFrom–dateTo
//   3. INSERT IGNORE TourRound (ไม่ซ้ำ ไม่ error)
// Pattern: Auto-generate rows from schedule template
//
// ── Method: saveRound(roundId, data, principal) ─────────────────────
// พนักงานสร้าง/แก้ไขรอบทัวร์
// - Create: INSERT TourRound + Audit
// - Update: Lock FOR UPDATE → ตรวจ capacity ≥ currentReservations
//           → UPDATE → Audit
// BR: ห้ามลด capacity ต่ำกว่าจำนวนที่จองไปแล้ว
//
// ── Method: add(bookingId, roundId, body, principal) ────────────────
// ★ จองทัวร์ 1 คน ★
// ขั้นตอน (ใน transaction):
//   1. eligibleBooking: ตรวจ booking status + ownership
//   2. lockRound: ล็อครอบทัวร์ (FOR UPDATE)
//   3. ตรวจ is_open + remainingSeats > 0
//   4. ตรวจ date อยู่ในช่วง checkIn–checkOut
//   5. คำนวณ Progressive Price:
//      existingCount = จำนวนคนที่จองแล้ว (ใน booking นี้)
//      sequence = existingCount + 1
//      unitPrice = sequence × baseRate
//      (คนที่ 1 = 1×rate, คนที่ 2 = 2×rate, คนที่ 3 = 3×rate ...)
//   6. INSERT BookingService + เพิ่ม booking total
//   7. เขียน AuditLog
// Pattern: Lock → Validate → Progressive Price → Insert → Adjust Total
// BR: Progressive pricing — ยิ่งจองมากคนยิ่งแพงต่อหัว
//
// ── Method: addParty(bookingId, roundId, body, principal) ────────────
// ★ จองทัวร์ทั้งกลุ่ม (หลายคนพร้อมกัน) ★
// ขั้นตอน (ใน transaction):
//   1-4. เหมือน add()
//   5. ตรวจว่า booking ยังไม่มีรายการทัวร์นี้ (ห้ามจองซ้ำ)
//   6. ตรวจ unit_price_cents = 0 (party booking ต้องฟรี)
//   7. วนสร้าง BookingService ตาม partySize:
//      แต่ละคนได้ participant_code = 'WEB-' + UUID
//      ทุกคน price = 0 (ฟรี)
//   8. เขียน AuditLog
// Pattern: Validate → Bulk Insert → Audit
// BR: Party booking ต้องฟรี (rate=0) + สร้าง participant codes
//
// ── Method: cancel(bookingServiceId, principal) ─────────────────────
// ★ ยกเลิกการจองทัวร์ ★
// ขั้นตอน (ใน transaction):
//   1. Lock BookingService (FOR UPDATE)
//   2. ตรวจว่าเป็นทัวร์ (TOUR) + ACTIVE + เป็นของ booking ที่ลูกค้าเป็นเจ้าของ
//   3. UPDATE status → CANCELLED
//   4. ลดยอด booking total (total − unit_price)
//   5. เขียน AuditLog
// Pattern: Lock → Validate → Cancel → Adjust Total → Audit
//
// ── Helper Functions ────────────────────────────────────────────────
// lockRound: ล็อค TourRound + ตรวจว่ามีอยู่จริง
// roundRecord: แปลง DB row → API response
// eligibleBooking: ตรวจ booking status + ownership + ดึง date range
// addAmount: เพิ่ม/ลดยอดรวม booking
// dateRange: คำนวณช่วงวัน checkIn–checkOut จาก BookingRoom
// normalizeTime: ปรับรูปแบบเวลา
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Progressive Pricing: sequence × baseRate (ยิ่งจองมากยิ่งแพง)
// - Participant Code: WEB-UUID สำหรับระบุตัวตนผู้เข้าร่วม
// - Auto-schedule: สร้างรอบอัตโนมัติจาก template (INSERT IGNORE)
// - Capacity check: ตรวจที่นั่งเหลือก่อนอนุญาต
// - Booking total adjustment: ปรับยอดรวมทุกครั้ง
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: จองทัวร์เดี่ยว/กลุ่ม / ยกเลิกทัวร์ / จัดการรอบทัวร์
// BR: Progressive pricing — คนที่ n จ่าย n × baseRate
// BR: Party booking ต้อง rate=0 (ฟรี)
// BR: ห้ามจองเกิน capacity
// BR: วันทัวร์ต้องอยู่ในช่วง checkIn–checkOut
// Entity: TourRound, BookingService, Service, Booking
// Table: TourRound, BookingService, Service, Booking, BookingRoom, AuditLog
//

// SQL สำหรับ TourRound/TourReservation; การจองและยกเลิกรอบล็อกจำนวนที่นั่งใน transaction
import { ApiError } from "../../middleware/errors.js";
import { writeAudit } from "../auth/repository.js";
import { centsToDecimal, decimalToCents } from "../bookings/money.js";
import { randomUUID } from "node:crypto";

export class ToursRepository {
  constructor(pool) { this.pool = pool; }

  async listRounds({ from, to }) {
    await this.ensureScheduledRounds(from, to);
    const [rows] = await this.pool.execute(`
      SELECT tr.tour_round_id AS id, tr.service_id AS serviceId, s.name,
             DATE_FORMAT(tr.tour_date, '%Y-%m-%d') AS tourDate,
             TIME_FORMAT(tr.start_time, '%H:%i:%s') AS startTime,
             tr.capacity, tr.status, CAST(s.default_rate AS CHAR) AS baseRate,
             tr.capacity - (
               SELECT COUNT(*) FROM TourReservation reservation
               JOIN Booking b ON b.booking_id = reservation.booking_id
               WHERE reservation.tour_round_id = tr.tour_round_id
                 AND reservation.status <> 'CANCELLED'
                 AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
                   OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))
             ) AS remainingSeats
      FROM TourRound tr JOIN Service s ON s.service_id = tr.service_id
      WHERE tr.tour_date BETWEEN ? AND ? AND tr.status = 'OPEN' AND s.active = TRUE AND s.visible = TRUE
      ORDER BY tr.tour_date, tr.start_time, tr.tour_round_id
    `, [from, to]);
    return rows.map(roundRecord);
  }

  async ensureScheduledRounds(from, to) {
    const [services] = await this.pool.execute(`
      SELECT service_id AS id, schedule_json AS schedule
      FROM Service
      WHERE service_kind = 'TOUR' AND active = TRUE AND visible = TRUE
        AND schedule_json IS NOT NULL
      ORDER BY service_id
    `);
    const values = [];
    for (const service of services) {
      const schedule = typeof service.schedule === "string" ? JSON.parse(service.schedule) : service.schedule;
      if (!Array.isArray(schedule?.times) || !Number.isSafeInteger(schedule.capacity)) continue;
      for (const date of dateRange(from, to)) {
        for (const startTime of schedule.times) {
          values.push([Number(service.id), date, normalizeTime(startTime), schedule.capacity]);
        }
      }
    }
    if (!values.length) return;
    const placeholders = values.map(() => "(?, ?, ?, ?, 'OPEN', NULL)").join(", ");
    await this.pool.execute(`
      INSERT IGNORE INTO TourRound
        (service_id, tour_date, start_time, capacity, status, created_by)
      VALUES ${placeholders}
    `, values.flat());
  }

  async saveRound(id, input, employeeId) {
    return this.#transaction(async (connection) => {
      const [services] = await connection.execute("SELECT service_id AS id FROM Service WHERE service_id = ? AND service_kind = 'TOUR' AND active = TRUE FOR UPDATE", [input.serviceId]);
      if (!services[0]) throw new ApiError(404, "TOUR_SERVICE_NOT_FOUND", "Tour service was not found");
      let resultId = id; let before = null;
      if (id) {
        const existing = await lockRound(connection, id); before = roundRecord(existing);
        const [[used]] = await connection.execute("SELECT COUNT(*) AS count FROM TourReservation WHERE tour_round_id = ? AND status <> 'CANCELLED'", [id]);
        if (input.capacity < Number(used.count)) throw new ApiError(409, "TOUR_CAPACITY_BELOW_RESERVED", "Capacity cannot be lower than reservations");
        await connection.execute("UPDATE TourRound SET service_id = ?, tour_date = ?, start_time = ?, capacity = ?, status = ? WHERE tour_round_id = ?", [input.serviceId, input.tourDate, input.startTime, input.capacity, input.status, id]);
      } else {
        const [result] = await connection.execute("INSERT INTO TourRound (service_id, tour_date, start_time, capacity, status, created_by) VALUES (?, ?, ?, ?, ?, ?)", [input.serviceId, input.tourDate, input.startTime, input.capacity, input.status, employeeId]);
        resultId = Number(result.insertId);
      }
      const after = roundRecord(await lockRound(connection, resultId));
      await writeAudit(connection, { entityType: "TourRound", entityId: resultId, action: id ? "TOUR_ROUND_UPDATED" : "TOUR_ROUND_CREATED", actor: { type: "employee", id: employeeId }, before, after });
      return after;
    });
  }

  async add(bookingId, customerId, input) {
    return this.#transaction(async (connection) => {
      const [bookingRows] = await connection.execute(`
        SELECT booking_id AS id, status, DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,
               DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut, hold_expires_at AS holdExpiresAt
        FROM Booking WHERE booking_id = ? AND customer_id = ? FOR UPDATE
      `, [bookingId, customerId]);
      const booking = bookingRows[0];
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
      if (!eligibleBooking(booking)) throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Booking cannot add a tour");
      const round = await lockRound(connection, input.tourRoundId);
      if (round.status !== "OPEN") throw new ApiError(409, "TOUR_ROUND_CLOSED", "Tour round is not open");
      if (round.tourDate < booking.checkIn || round.tourDate >= booking.checkOut) throw new ApiError(400, "TOUR_DATE_OUTSIDE_STAY", "Tour date must be inside the stay");
      const [[used]] = await connection.execute(`
        SELECT COUNT(*) AS count FROM TourReservation reservation
        JOIN Booking b ON b.booking_id = reservation.booking_id
        WHERE reservation.tour_round_id = ? AND reservation.status <> 'CANCELLED'
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))
      `, [input.tourRoundId]);
      if (Number(used.count) >= round.capacity) throw new ApiError(409, "TOUR_CAPACITY_FULL", "Tour round has no remaining seats");
      const [[uses]] = await connection.execute(`
        SELECT COUNT(*) AS count FROM TourReservation reservation
        JOIN TourRound other_round ON other_round.tour_round_id = reservation.tour_round_id
        JOIN Booking b ON b.booking_id = reservation.booking_id
        WHERE reservation.participant_code = ? AND other_round.tour_date = ?
          AND reservation.status <> 'CANCELLED'
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))
      `, [input.participantCode, round.tourDate]);
      const sequence = Number(uses.count) + 1;
      const unitPriceCents = decimalToCents(round.baseRate) * sequence;
      const unitPrice = centsToDecimal(unitPriceCents);
      const reservationStatus = booking.status === "PENDING_PAYMENT" ? "PENDING_PAYMENT" : "CONFIRMED";
      const [result] = await connection.execute(`
        INSERT INTO TourReservation
          (booking_id, tour_round_id, participant_code, participant_name,
           usage_sequence_for_day, unit_price_snapshot, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [bookingId, input.tourRoundId, input.participantCode, input.participantName, sequence, unitPrice, reservationStatus]);
      await addAmount(connection, bookingId, unitPriceCents);
      const response = { id: Number(result.insertId), bookingId, tourRoundId: input.tourRoundId,
        participantCode: input.participantCode, participantName: input.participantName,
        usageSequenceForDay: sequence, unitPrice, status: reservationStatus };
      await writeAudit(connection, { entityType: "TourReservation", entityId: response.id, action: "TOUR_PARTICIPANT_ADDED", actor: { type: "customer", id: customerId }, after: response });
      return response;
    });
  }

  async addParty(bookingId, customerId, input) {
    return this.#transaction(async (connection) => {
      const [bookingRows] = await connection.execute(`
        SELECT b.booking_id AS id, b.status,
               DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
               DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
               b.hold_expires_at AS holdExpiresAt, br.guest_count AS guestCount
        FROM Booking b JOIN BookingRoom br ON br.booking_id = b.booking_id
        WHERE b.booking_id = ? AND b.customer_id = ? AND br.booking_room_id = ?
        FOR UPDATE
      `, [bookingId, customerId, input.bookingRoomId]);
      const booking = bookingRows[0];
      if (!booking) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");
      if (!eligibleBooking(booking)) throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Booking cannot add a tour");
      if (input.quantity > Number(booking.guestCount)) {
        throw new ApiError(400, "TOUR_PARTY_TOO_LARGE", "Party exceeds the booked guest count");
      }
      const round = await lockRound(connection, input.tourRoundId);
      if (round.status !== "OPEN") throw new ApiError(409, "TOUR_ROUND_CLOSED", "Tour round is not open");
      if (round.tourDate < booking.checkIn || round.tourDate >= booking.checkOut) {
        throw new ApiError(400, "TOUR_DATE_OUTSIDE_STAY", "Tour date must be inside the stay");
      }
      if (decimalToCents(round.baseRate) !== 0) {
        throw new ApiError(409, "TOUR_PAYMENT_NOT_SUPPORTED", "Customer tours must be free");
      }
      const [[used]] = await connection.execute(`
        SELECT COUNT(*) AS count FROM TourReservation reservation
        JOIN Booking b ON b.booking_id = reservation.booking_id
        WHERE reservation.tour_round_id = ? AND reservation.status <> 'CANCELLED'
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))
      `, [input.tourRoundId]);
      if (Number(used.count) + input.quantity > round.capacity) {
        throw new ApiError(409, "TOUR_CAPACITY_FULL", "Tour round has insufficient remaining seats");
      }
      const status = booking.status === "PENDING_PAYMENT" ? "PENDING_PAYMENT" : "CONFIRMED";
      const reservations = [];
      for (let index = 0; index < input.quantity; index += 1) {
        const participantCode = `WEB-${randomUUID()}`.toUpperCase();
        const [result] = await connection.execute(`
          INSERT INTO TourReservation
            (booking_id, tour_round_id, participant_code, participant_name,
             usage_sequence_for_day, unit_price_snapshot, status)
          VALUES (?, ?, ?, NULL, 1, 0.00, ?)
        `, [bookingId, input.tourRoundId, participantCode, status]);
        const reservation = {
          id: Number(result.insertId), participantCode, status, unitPrice: "0.00"
        };
        reservations.push(reservation);
        await writeAudit(connection, {
          entityType: "TourReservation", entityId: reservation.id,
          action: "TOUR_PARTICIPANT_ADDED", actor: { type: "customer", id: customerId },
          after: { ...reservation, bookingId, tourRoundId: input.tourRoundId }
        });
      }
      return {
        bookingId, tourRoundId: input.tourRoundId, bookingRoomId: input.bookingRoomId,
        quantity: input.quantity, reservations, amount: "0.00", status
      };
    });
  }

  async cancel(bookingId, reservationId, customerId) {
    return this.#transaction(async (connection) => {
      const [rows] = await connection.execute(`
        SELECT reservation.tour_reservation_id AS id, reservation.status,
               CAST(reservation.unit_price_snapshot AS CHAR) AS unitPrice,
               b.status AS bookingStatus, b.hold_expires_at AS holdExpiresAt
        FROM TourReservation reservation JOIN Booking b ON b.booking_id = reservation.booking_id
        WHERE reservation.tour_reservation_id = ? AND reservation.booking_id = ? AND b.customer_id = ? FOR UPDATE
      `, [reservationId, bookingId, customerId]);
      const reservation = rows[0];
      if (!reservation) throw new ApiError(404, "TOUR_RESERVATION_NOT_FOUND", "Tour reservation was not found");
      if (reservation.status === "CANCELLED") return { id: reservationId, bookingId, status: "CANCELLED", unitPrice: reservation.unitPrice };
      if (!eligibleBooking({ status: reservation.bookingStatus, holdExpiresAt: reservation.holdExpiresAt })) {
        throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Tour can no longer be cancelled");
      }
      await connection.execute("UPDATE TourReservation SET status = 'CANCELLED' WHERE tour_reservation_id = ?", [reservationId]);
      await addAmount(connection, bookingId, -decimalToCents(reservation.unitPrice));
      const response = { id: reservationId, bookingId, status: "CANCELLED", unitPrice: reservation.unitPrice };
      await writeAudit(connection, { entityType: "TourReservation", entityId: reservationId, action: "TOUR_PARTICIPANT_CANCELLED", actor: { type: "customer", id: customerId }, before: reservation, after: response });
      return response;
    });
  }

  async #transaction(work) {
    const connection = await this.pool.getConnection();
    try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }
    catch (error) { await connection.rollback(); if (error?.code === "ER_DUP_ENTRY") throw new ApiError(409, "TOUR_CONFLICT", "Tour record already exists"); throw error; }
    finally { connection.release(); }
  }
}

async function lockRound(connection, id) {
  const [rows] = await connection.execute(`SELECT tr.tour_round_id AS id, tr.service_id AS serviceId,
    DATE_FORMAT(tr.tour_date, '%Y-%m-%d') AS tourDate, TIME_FORMAT(tr.start_time, '%H:%i:%s') AS startTime,
    tr.capacity, tr.status, CAST(s.default_rate AS CHAR) AS baseRate
    FROM TourRound tr JOIN Service s ON s.service_id = tr.service_id WHERE tr.tour_round_id = ? FOR UPDATE`, [id]);
  if (!rows[0]) throw new ApiError(404, "TOUR_ROUND_NOT_FOUND", "Tour round was not found"); return rows[0];
}
function roundRecord(row) { return { ...row, id: Number(row.id), serviceId: Number(row.serviceId), capacity: Number(row.capacity), remainingSeats: row.remainingSeats == null ? undefined : Math.max(0, Number(row.remainingSeats)) }; }
function eligibleBooking(booking) { return (booking.status === "PENDING_PAYMENT" && new Date(booking.holdExpiresAt).valueOf() > Date.now()) || ["PAYMENT_REVIEW","CONFIRMED","LATE_ARRIVAL","CHECKED_IN"].includes(booking.status); }
async function addAmount(connection, bookingId, cents) { const amount = centsToDecimal(Math.abs(cents)); const op = cents >= 0 ? "+" : "-"; await connection.execute(`UPDATE Booking SET service_subtotal_snapshot = service_subtotal_snapshot ${op} ?, total_snapshot = total_snapshot ${op} ? WHERE booking_id = ?`, [amount, amount, bookingId]); }

function dateRange(from, to) {
  const dates = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function normalizeTime(value) {
  const text = String(value);
  return text.length === 5 ? `${text}:00` : text;
}
