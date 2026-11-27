/**
 * โครงสร้างไฟล์: api/modules/bookings/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล การจองห้องพัก
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// SQL สำหรับ Booking และข้อมูลลูก เช่น BookingRoom, BookingPromotion, BookingService และ ServiceUsage
// การคิดยอดจริงและการสร้างข้อมูล snapshot ตอนจองอยู่ใน transaction ของไฟล์นี้
// ─── นำเข้าโมดูลที่จำเป็น ───
import crypto from "node:crypto"; // ใช้สร้างรหัสการจองแบบสุ่ม (booking code)

import { ApiError } from "../../middleware/errors.js"; // class สำหรับส่ง error กลับไปยัง client พร้อม HTTP status code
import { writeAudit } from "../auth/repository.js"; // ฟังก์ชันบันทึก audit log ทุกครั้งที่ข้อมูลเปลี่ยนแปลง
import { centsToDecimal, decimalToCents, percentageOfCents } from "./money.js";
// centsToDecimal: แปลงจำนวนเงินจาก "สตางค์" (integer) → "บาท" (string "1234.56")
// decimalToCents: แปลงจำนวนเงินจาก "บาท" (string) → "สตางค์" (integer)
// percentageOfCents: คำนวณเปอร์เซ็นต์ของจำนวนเงิน (เช่น 20% ของ 10000 สตางค์ = 2000 สตางค์)
// ** ทำไมใช้ integer (สตางค์) แทน decimal? → เพื่อป้องกันปัญหาทศนิยมลอย (floating point) เช่น 0.1 + 0.2 ≠ 0.3

const MAX_MONEY_CENTS = 999_999_999_999; // จำนวนเงินสูงสุดที่ระบบรองรับ (ประมาณ 10,000 ล้านบาท) → ป้องกัน overflow

// ═══════════════════════════════════════════════════════════════════
// CLASS: BookingsRepository
// หน้าที่: จัดการข้อมูลการจองทั้งหมดในฐานข้อมูล
// รูปแบบ: Repository Pattern → routes.js เรียก service.js เรียก repository.js นี้
// ═══════════════════════════════════════════════════════════════════
export class BookingsRepository {
  constructor(pool) {
    this.pool = pool; // MySQL connection pool → ใช้ดึง connection เมื่อต้อง query
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: createCustomerBooking
  // หน้าที่: สร้างการจองใหม่ (ทั้งจองออนไลน์และ Walk-in)
  // ขั้นตอน: ล็อคข้อมูล → ตรวจสอบ → คำนวณราคา → INSERT 5 ตาราง → บันทึก audit
  // ทำงานใน transaction → ถ้า error ที่ขั้นตอนใด ข้อมูลทั้งหมดจะ rollback กลับ
  // ─────────────────────────────────────────────────────────────────
  async createCustomerBooking(input, customerId, options = {}) {
    let status = options.status ?? "PENDING_PAYMENT"; // สถานะเริ่มต้น: รอชำระเงิน (ถ้าไม่ระบุ)
    const channel = options.channel ?? "ONLINE"; // ช่องทาง: ONLINE (เว็บ) หรือ WALK_IN (เข้ามาหน้าเคาน์เตอร์)
    const actor = options.actor ?? { type: "customer", id: customerId }; // ผู้กระทำ: ลูกค้าหรือพนักงาน (สำหรับ audit log)
    const connection = await this.pool.getConnection(); // ดึง connection จาก pool เพื่อเริ่ม transaction
    try {
      await connection.beginTransaction(); // ── เริ่ม TRANSACTION ── ทุกอย่างหลังจากนี้ต้องสำเร็จทั้งหมดหรือล้มเหลวทั้งหมด
      // ── ขั้นที่ 1: ล็อคและตรวจสอบข้อมูล (Locking Phase) ──
      // ทำไมต้องล็อค? → ป้องกัน 2 คนจองห้องเดียวกันพร้อมกัน (race condition)

      const requestedByType = countRequestedRooms(input.rooms); // นับจำนวนห้องที่ต้องการ แยกตามประเภท เช่น {1: 2, 3: 1} = Deluxe 2 ห้อง, Suite 1 ห้อง
      const typeIds = [...requestedByType.keys()].sort((left, right) => left - right); // เรียง ID ประเภทห้อง → ล็อคตามลำดับเพื่อป้องกัน deadlock
      const roomTypes = await lockRoomTypes(connection, typeIds); // ล็อคและดึงข้อมูลราคาของแต่ละประเภทห้อง (SELECT ... FOR UPDATE)
      validateRoomSelections(input.rooms, roomTypes); // ตรวจสอบ: จำนวนแขกไม่เกิน capacity ของห้อง
      await lockInventoryRooms(connection, typeIds); // ล็อคห้องจริงทั้งหมดในประเภทที่ต้องการ → ป้องกันการแก้ไขพร้อมกัน
      await ensureInventory(connection, input, requestedByType, roomTypes); // ตรวจสอบ: ห้องว่างเพียงพอ (ห้องทั้งหมด - ห้องที่จองแล้ว - ห้องที่ปิด)
      const promotions = await lockPromotions(connection, input.promotionCodes); // ล็อคและตรวจสอบโค้ดส่วนลด (ใช้งานได้, ยังไม่หมดอายุ)
      const calculated = calculateBooking(input, roomTypes, promotions); // คำนวณราคาทั้งหมด: ค่าห้อง + บริการ - ส่วนลด = ยอดรวม
      if (channel === "ONLINE" && calculated.totalCents === 0) status = "CONFIRMED"; // ถ้าจองออนไลน์และยอดรวม = 0 บาท → ข้ามขั้นตอนชำระเงิน ตั้งสถานะเป็น CONFIRMED เลย
      // ── ขั้นที่ 2: เตรียมข้อมูลลูกค้า ──
      const resolvedCustomerId = options.walkInCustomer
        ? await resolveWalkInCustomer(connection, options.walkInCustomer, actor.id) // Walk-in: หาหรือสร้างลูกค้าจากเอกสารประจำตัว
        : customerId; // จองออนไลน์: ใช้ customer ID ที่ล็อกอินอยู่
      const bookingCode = createBookingCode(); // สร้างรหัสการจอง เช่น "TKC-M1ABC2-3D4E5F"

      // ── ขั้นที่ 3: INSERT ตารางหลัก Booking ──
      // ** Snapshot Pattern: "ถ่ายภาพ" ราคาไว้ตอนจอง → ถ้าราคาห้องเปลี่ยนภายหลัง จะไม่กระทบการจองนี้
      // ** hold_expires_at: ถ้าสถานะ PENDING_PAYMENT → ตั้ง timeout 15 นาที → ถ้าไม่ชำระเงินภายในเวลา จะหมดอายุ
      const [bookingResult] = await connection.execute(`
        INSERT INTO Booking
          (booking_code, customer_id, status, status_changed_at, channel,
           check_in_date, check_out_date, hold_expires_at, deposit_rate,
           room_subtotal_snapshot, service_subtotal_snapshot,
           discount_total_snapshot, total_snapshot)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?,
                IF(? = 'PENDING_PAYMENT', DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE), NULL),
                ?, ?, ?, ?, ?)
      `, [
        bookingCode,           // รหัสการจอง
        resolvedCustomerId,    // ID ลูกค้า
        status,                // สถานะ: PENDING_PAYMENT หรือ CONFIRMED
        channel,               // ช่องทาง: ONLINE หรือ WALK_IN
        input.checkIn,         // วันเช็คอิน
        input.checkOut,        // วันเช็คเอาท์
        status,                // ใช้ตรวจว่าต้องตั้ง hold_expires_at ไหม
        calculated.depositRate,            // อัตราเงินมัดจำ: 20% (1 ห้อง), 40% (หลายห้อง), 100% (ชำระเต็ม)
        centsToDecimal(calculated.roomSubtotalCents),    // ค่าห้องรวม (snapshot)
        centsToDecimal(calculated.serviceSubtotalCents), // ค่าบริการรวม (snapshot)
        centsToDecimal(calculated.discountTotalCents),   // ส่วนลดรวม (snapshot)
        centsToDecimal(calculated.totalCents)            // ยอดรวมทั้งหมด (snapshot)
      ]);

      // ── ขั้นที่ 4: INSERT ตาราง BookingRoom (ห้องแต่ละห้องในการจอง) ──
      const bookingId = Number(bookingResult.insertId); // ดึง ID ของ Booking ที่เพิ่ง INSERT
      const bookingRooms = [];
      for (const room of input.rooms) { // วนลูปแต่ละห้องที่ลูกค้าเลือก
        const roomType = roomTypes.get(room.roomTypeId); // ดึงข้อมูลประเภทห้อง (ราคา, ความจุ)
        const nightlyRateCents = decimalToCents(roomType.pricePerNight); // แปลงราคาต่อคืนเป็น "สตางค์"
        const netAmountCents = multiplyMoney(nightlyRateCents, input.nights); // ราคาต่อคืน × จำนวนคืน = ค่าห้องรวม
        const [result] = await connection.execute(`
          INSERT INTO BookingRoom
            (booking_id, room_type_id, guest_count, nightly_rate_snapshot, net_amount)
          VALUES (?, ?, ?, ?, ?)
        `, [
          bookingId,
          room.roomTypeId,                     // ประเภทห้อง
          room.guestCount,                     // จำนวนแขก
          centsToDecimal(nightlyRateCents),     // ราคาต่อคืน ณ ตอนจอง (snapshot)
          centsToDecimal(netAmountCents)        // ค่าห้องรวม = ราคาต่อคืน × จำนวนคืน
        ]);
        bookingRooms.push({ // เก็บไว้ใช้ต่อใน assignPhysicalRooms
          id: Number(result.insertId),
          roomTypeId: room.roomTypeId,
          guestCount: room.guestCount,
          nightlyRate: centsToDecimal(nightlyRateCents),
          netAmount: centsToDecimal(netAmountCents)
        });
      }

      // ── ขั้นที่ 5: จับคู่ห้องจริง (เฉพาะ Walk-in เท่านั้น) ──
      // การจองออนไลน์จะยังไม่ assign ห้องจริง → พนักงานจะ assign ทีหลัง
      await assignPhysicalRooms(
        connection,
        bookingRooms,
        options.roomAssignments ?? [], // Walk-in จะส่ง room IDs มา, Online จะเป็น []
        input,
        actor
      );

      // ── ขั้นที่ 6: INSERT ตาราง BookingPromotion (โปรโมชั่นที่ใช้) ──
      // บันทึกข้อมูลส่วนลดแบบ "stacked" → โปรโมชั่นตัวที่ 2 ลดจากยอดหลังโปรโมชั่นตัวที่ 1
      for (const promotion of calculated.promotions) {
        await connection.execute(`
          INSERT INTO BookingPromotion
            (booking_id, promotion_id, sequence_no, percent_snapshot,
             base_amount_before, discount_amount, base_amount_after)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `, [
          bookingId,
          promotion.id,            // ID โปรโมชั่น
          promotion.sequence,      // ลำดับที่ใช้ (1, 2, 3...)
          promotion.percent,       // เปอร์เซ็นต์ส่วนลด (snapshot)
          promotion.baseBefore,    // ยอดก่อนลด
          promotion.discountAmount,// จำนวนเงินที่ลด
          promotion.baseAfter      // ยอดหลังลด
        ]);
      }

      // ── ขั้นที่ 7: INSERT ตาราง BookingService + ServiceUsage (อาหารเช้า) ──
      // ถ้าลูกค้าเลือกอาหารเช้า → สร้าง 1 BookingService + หลาย ServiceUsage (แต่ละห้อง × แต่ละวัน)
      if (input.breakfastDates.length > 0) {
        const [serviceResult] = await connection.execute(`
          INSERT INTO BookingService (booking_id, service_id, status)
          VALUES (?, 1, 'SELECTED')
        `, [bookingId]); // service_id = 1 คือ "อาหารเช้า" (hardcoded)
        for (let index = 0; index < bookingRooms.length; index += 1) {
          const room = bookingRooms[index]; // วนลูปแต่ละห้อง
          const roomType = roomTypes.get(room.roomTypeId);
          for (const usageDate of input.breakfastDates) { // วนลูปแต่ละวันที่เลือกอาหารเช้า
            await connection.execute(`
              INSERT INTO ServiceUsage
                (booking_service_id, booking_room_id, usage_date,
                 unit_price_snapshot, quantity, status)
              VALUES (?, ?, ?, ?, 1, 'ACTIVE')
            `, [
              serviceResult.insertId, // FK → BookingService
              room.id,                // ห้องไหน
              usageDate,              // วันไหน
              roomType.breakfastDailyRate // ราคาอาหารเช้าต่อวัน (snapshot จากประเภทห้อง)
            ]);
          }
        }
      }

      // ── ขั้นที่ 8: สร้าง response object และบันทึก Audit Log ──
      const [bookingRows] = await connection.execute(`
        SELECT hold_expires_at AS holdExpiresAt, created_at AS createdAt
        FROM Booking WHERE booking_id = ?
      `, [bookingId]); // ดึงข้อมูลที่ DB สร้างให้ (timestamp)

      // ประกอบ response object ส่งกลับไปยัง client
      const response = {
        id: bookingId,
        bookingCode,
        status,
        channel,
        checkIn: input.checkIn,
        checkOut: input.checkOut,
        nights: input.nights,
        holdExpiresAt: bookingRows[0].holdExpiresAt, // เวลาหมดอายุ (ถ้ารอชำระเงิน = 15 นาที)
        depositRate: calculated.depositRate,
        roomSubtotal: centsToDecimal(calculated.roomSubtotalCents),
        serviceSubtotal: centsToDecimal(calculated.serviceSubtotalCents),
        discountTotal: centsToDecimal(calculated.discountTotalCents),
        total: centsToDecimal(calculated.totalCents),
        paymentDue: centsToDecimal(calculated.paymentDueCents), // ยอดที่ต้องจ่าย = total × depositRate%
        rooms: bookingRooms,
        breakfastDates: input.breakfastDates,
        promotions: calculated.promotions,
        createdAt: bookingRows[0].createdAt
      };

      // บันทึก Audit Log → ใครทำอะไร เมื่อไหร่ ข้อมูลหลังเปลี่ยนแปลงคืออะไร
      await writeAudit(connection, {
        entityType: "Booking",
        entityId: bookingId,
        action: "BOOKING_CREATED",
        actor,       // ใครทำ: { type: "customer"|"employee", id: ... }
        after: response // ข้อมูลหลังสร้าง
      });

      await connection.commit(); // ── COMMIT ── ทุก INSERT สำเร็จ → บันทึกลง DB จริง
      return response;
    } catch (error) {
      await connection.rollback(); // ── ROLLBACK ── มี error → ยกเลิกทุก INSERT ที่ทำไป
      throw error; // ส่ง error ต่อไปยัง service → routes → client
    } finally {
      connection.release(); // คืน connection กลับ pool (ทำเสมอไม่ว่าสำเร็จหรือไม่)
    }
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: createWalkIn
  // หน้าที่: จองแบบ Walk-in (ลูกค้าเข้ามาหน้าเคาน์เตอร์)
  // เรียก createCustomerBooking ด้วย options พิเศษ:
  //   - สถานะ = CONFIRMED (ไม่ต้องรอชำระเงิน เพราะจ่ายหน้าเคาน์เตอร์)
  //   - ช่องทาง = WALK_IN
  //   - actor = พนักงาน (ไม่ใช่ลูกค้า)
  //   - assign ห้องจริงทันที
  // ─────────────────────────────────────────────────────────────────
  async createWalkIn(input, customerInput, employeeId) {
    return this.createCustomerBooking(input, null, {
      status: "CONFIRMED",          // ข้ามขั้นตอนชำระเงิน
      channel: "WALK_IN",           // ระบุว่ามาจากหน้าเคาน์เตอร์
      actor: { type: "employee", id: employeeId }, // ผู้กระทำ = พนักงาน
      roomAssignments: customerInput.roomAssignments, // ห้องจริงที่เลือก
      walkInCustomer: customerInput  // ข้อมูลลูกค้า (ชื่อ, เอกสาร, เบอร์โทร)
    });
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: listStaff
  // หน้าที่: แสดงรายการการจองสำหรับพนักงาน (pagination + filter)
  // ใช้ใน: หน้ารายการการจองของ reception/admin
  // ─────────────────────────────────────────────────────────────────
  async listStaff({ page, limit, channel, status }) {
    // สร้าง WHERE clause แบบ dynamic → ใส่เฉพาะ filter ที่ส่งมา
    const clauses = [];
    const values = [];
    if (channel) { // กรองตามช่องทาง: ONLINE / WALK_IN
      clauses.push("b.channel = ?");
      values.push(channel);
    }
    if (status) { // กรองตามสถานะ: PENDING_PAYMENT / CONFIRMED / CHECKED_IN / ...
      clauses.push("b.status = ?");
      values.push(status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

    // Query 1: นับจำนวนทั้งหมด (สำหรับ pagination)
    const [[countRow]] = await this.pool.execute(
      `SELECT COUNT(*) AS total FROM Booking b ${where}`,
      values
    );

    // Query 2: ดึงข้อมูลตาม page (JOIN Customer เพื่อดึงชื่อลูกค้า)
    const [rows] = await this.pool.execute(`
      SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,
             b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
             CAST(b.total_snapshot AS CHAR) AS total,
             c.customer_id AS customerId, c.full_name AS customerName,
             b.created_at AS createdAt
      FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id
      ${where}
      ORDER BY b.created_at DESC, b.booking_id DESC
      LIMIT ? OFFSET ?
    `, [...values, limit, (page - 1) * limit]); // OFFSET = (หน้าที่ - 1) × จำนวนต่อหน้า

    return { data: rows, meta: { page, limit, total: Number(countRow.total) } };
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: getStaff
  // หน้าที่: ดึงรายละเอียดการจองแบบเต็ม (สำหรับพนักงาน)
  // ดึง 5 ส่วนพร้อมกัน (Promise.all): ห้อง, บริการ, ทัวร์, การชำระเงิน, timeline
  // แล้วคำนวณยอดชำระและยอดค้าง
  // ─────────────────────────────────────────────────────────────────
  async getStaff(bookingId) {
    // ── Query หลัก: ดึงข้อมูล Booking + Customer ──
    const [rows] = await this.pool.execute(`
      SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,
             -- ตรวจว่าพนักงานยกเลิกได้ไหม: ต้องเป็น PENDING_PAYMENT และยังไม่มี Payment เลย
             (b.status = 'PENDING_PAYMENT' AND NOT EXISTS (
               SELECT 1 FROM Payment p WHERE p.booking_id = b.booking_id
             )) AS canStaffCancelUnpaid,
             b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
             b.hold_expires_at AS holdExpiresAt,
             CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,
             CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,
             CAST(b.total_snapshot AS CHAR) AS total,
             c.customer_id AS customerId, c.full_name AS customerName,
             c.email AS customerEmail, c.phone AS customerPhone,
             c.member_status AS customerMemberStatus
      FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id
      WHERE b.booking_id = ? LIMIT 1
    `, [bookingId]);
    const booking = rows[0];
    if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");

    // ── 5 Queries พร้อมกัน (Promise.all) → เร็วกว่าทำทีละอัน ──
    const [rooms, services, tours, payments, timeline] = await Promise.all([
      // [1] ห้องในการจอง + ห้องจริงที่ assign (ถ้ามี)
      this.pool.execute(`
        SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId,
               rt.type_name AS roomTypeName, br.guest_count AS guestCount,
               CAST(br.nightly_rate_snapshot AS CHAR) AS nightlyRate,
               CAST(br.net_amount AS CHAR) AS netAmount,
               ra.room_id AS assignedRoomId, r.room_code AS assignedRoomCode
        FROM BookingRoom br
        JOIN RoomType rt ON rt.room_type_id = br.room_type_id
        LEFT JOIN RoomAssignment ra ON ra.assignment_id = (
          SELECT MAX(current_ra.assignment_id)
          FROM RoomAssignment current_ra
          WHERE current_ra.booking_room_id = br.booking_room_id
            AND current_ra.effective_to > current_ra.effective_from
        )
        LEFT JOIN Room r ON r.room_id = ra.room_id
        WHERE br.booking_id = ? ORDER BY br.booking_room_id
      `, [bookingId]).then(([records]) => records),

      // [2] บริการ (อาหารเช้า ฯลฯ) พร้อมราคาแต่ละรายการ
      // amount คำนวณจาก ServiceUsage ตัวแรกของ BookingService → รวมยอดทั้งหมดที่ต้องจ่าย
      this.pool.execute(`
        SELECT bs.booking_service_id AS id, s.name, bs.status,
               su.usage_date AS usageDate,
               TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,
               su.quantity, CAST(CAST(CASE WHEN su.service_usage_id = (
                 SELECT MIN(first_usage.service_usage_id) FROM ServiceUsage first_usage
                 WHERE first_usage.booking_service_id = bs.booking_service_id
                   AND first_usage.status = 'ACTIVE'
               ) THEN (
                 SELECT COALESCE(SUM(charged.unit_price_snapshot * charged.quantity), 0)
                 FROM ServiceUsage charged
                 WHERE charged.booking_service_id = bs.booking_service_id
                   AND (charged.status = 'PASS_CHARGE'
                     OR (charged.status = 'ACTIVE' AND charged.unit_price_snapshot > 0))
               ) ELSE 0 END AS DECIMAL(12,2)) AS CHAR) AS amount
        FROM BookingService bs
        JOIN Service s ON s.service_id = bs.service_id
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id
        WHERE bs.booking_id = ? AND bs.status = 'SELECTED' AND su.status = 'ACTIVE'
        ORDER BY bs.booking_service_id, su.usage_date, su.start_time
      `, [bookingId]).then(([records]) => records),

      // [3] ทัวร์ที่จอง (GROUP BY รอบทัวร์ → รวมจำนวนคนและราคา)
      this.pool.execute(`
        SELECT s.name,
               JSON_UNQUOTE(JSON_EXTRACT(s.schedule_json, '$.location')) AS location,
               DATE_FORMAT(round_data.tour_date, '%Y-%m-%d') AS tourDate,
               TIME_FORMAT(round_data.start_time, '%H:%i:%s') AS startTime,
               COUNT(*) AS quantity, CAST(SUM(tr.unit_price_snapshot) AS CHAR) AS amount
        FROM TourReservation tr
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id
        JOIN Service s ON s.service_id = round_data.service_id
        WHERE tr.booking_id = ? AND tr.status <> 'CANCELLED'
        GROUP BY tr.tour_round_id, s.name, location, round_data.tour_date, round_data.start_time
        ORDER BY round_data.tour_date, round_data.start_time, tr.tour_round_id
      `, [bookingId]).then(([records]) => records.map((record) => ({
        ...record, quantity: Number(record.quantity)
      }))),

      // [4] ประวัติการชำระเงินทั้งหมด
      this.pool.execute(`
        SELECT payment_id AS id, transaction_type AS transactionType,
               direction, method, CAST(amount AS CHAR) AS amount, status,
               submitted_at AS submittedAt, verified_at AS verifiedAt
        FROM Payment
        WHERE booking_id = ?
        ORDER BY COALESCE(submitted_at, requested_at, created_at), payment_id
      `, [bookingId]).then(([records]) => records.map((record) => ({
        ...record, id: Number(record.id)
      }))),

      // [5] Timeline (ประวัติการเปลี่ยนแปลงสถานะ จาก AuditLog)
      // แสดงใครทำอะไรเมื่อไหร่ เช่น "ลูกค้าสร้างการจอง", "พนักงานยืนยันการชำระเงิน"
      this.pool.execute(`
        SELECT log.action, log.reason,
               COALESCE(
                 JSON_UNQUOTE(JSON_EXTRACT(log.after_data, '$.status')),
                 JSON_UNQUOTE(JSON_EXTRACT(log.after_data, '$.booking.status'))
               ) AS status,
               log.actor_type AS actorType,
               COALESCE(customer.full_name, employee.name,
                 CASE log.actor_type WHEN 'CUSTOMER' THEN 'ลูกค้า'
                      WHEN 'EMPLOYEE' THEN 'พนักงาน' ELSE 'ระบบ' END) AS actorName,
               DATE_FORMAT(log.created_at, '%Y-%m-%d %H:%i') AS createdAt
        FROM AuditLog log
        LEFT JOIN Customer customer ON customer.customer_id = log.actor_customer_id
        LEFT JOIN Employee employee ON employee.employee_id = log.actor_employee_id
        WHERE log.entity_type = 'Booking' AND log.entity_id = ?
        ORDER BY log.created_at, log.audit_log_id
      `, [bookingId]).then(([records]) => records)
    ]);

    // ── คำนวณยอดชำระ vs ยอดค้าง ──
    // วนลูป payments: ถ้าสถานะ VERIFIED/COMPLETED/APPROVED → รวมยอด
    // direction = 'IN' (ลูกค้าจ่ายเข้า) → บวก, 'OUT' (คืนเงิน) → ลบ
    const paidCents = payments.reduce((sum, payment) => {
      if (!['VERIFIED', 'COMPLETED', 'APPROVED'].includes(payment.status)) return sum;
      const amount = decimalToCents(payment.amount);
      return sum + (payment.direction === 'OUT' ? -amount : payment.direction === 'IN' ? amount : 0);
    }, 0);
    const totalCents = decimalToCents(booking.total);

    // ประกอบ response สุดท้าย
    return {
      id: Number(booking.id),
      bookingCode: booking.bookingCode,
      status: booking.status,
      channel: booking.channel,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      holdExpiresAt: booking.holdExpiresAt,
      roomSubtotal: booking.roomSubtotal,
      serviceSubtotal: booking.serviceSubtotal,
      discountTotal: booking.discountTotal,
      total: booking.total,
      payment: {
        paid: centsToDecimal(paidCents),                         // ยอดที่จ่ายแล้ว
        outstanding: centsToDecimal(Math.max(0, totalCents - paidCents)) // ยอดค้างชำระ (ไม่ต่ำกว่า 0)
      },
      customer: { // ข้อมูลลูกค้า
        id: Number(booking.customerId),
        fullName: booking.customerName,
        email: booking.customerEmail,
        phone: booking.customerPhone,
        memberStatus: booking.customerMemberStatus
      },
      rooms,
      services,
      tours,
      payments,
      timeline
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: listMine
  // หน้าที่: แสดงรายการการจองของลูกค้าตัวเอง (pagination)
  // พิเศษ: คำนวณ effectiveStatus → ถ้า PENDING_PAYMENT และหมดเวลา → แสดงเป็น "EXPIRED"
  // ─────────────────────────────────────────────────────────────────
  async listMine(customerId, { page, limit }) {
    const offset = (page - 1) * limit;
    const [[countRow]] = await this.pool.execute(
      "SELECT COUNT(*) AS total FROM Booking WHERE customer_id = ?",
      [customerId]
    );
    const [rows] = await this.pool.execute(`
      SELECT b.booking_id AS id, b.booking_code AS bookingCode,
             b.status, b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
             b.hold_expires_at AS holdExpiresAt,
             CAST(b.deposit_rate AS CHAR) AS depositRate,
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,
             (SELECT GROUP_CONCAT(p.code ORDER BY bp.sequence_no SEPARATOR ', ')
              FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id
              WHERE bp.booking_id = b.booking_id) AS promotionCodes,
             CAST(b.total_snapshot AS CHAR) AS total,
             b.created_at AS createdAt, b.updated_at AS updatedAt,
             -- effectiveStatus: สถานะที่แสดงให้ลูกค้าเห็น
             -- ถ้ายังไม่จ่ายเงินและหมดเวลา 15 นาที → แสดงเป็น EXPIRED
             CASE
               WHEN b.status = 'PENDING_PAYMENT'
                    AND b.hold_expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
               ELSE b.status
             END AS effectiveStatus
      FROM Booking b
      WHERE b.customer_id = ?
      ORDER BY b.created_at DESC, b.booking_id DESC
      LIMIT ? OFFSET ?
    `, [customerId, limit, offset]);
    return { data: rows, meta: { page, limit, total: Number(countRow.total) } };
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: getMine
  // หน้าที่: ดึงรายละเอียดการจองแบบเต็ม (สำหรับลูกค้า)
  // ดึง 8 ส่วนพร้อมกัน (Promise.all): ห้อง, ทัวร์, บริการ, โปรโมชั่น,
  //   ยอดชำระ, timeline, รีวิว, คำขอคืนเงิน
  // ─────────────────────────────────────────────────────────────────
  async getMine(bookingId, customerId) {
    const [bookingRows] = await this.pool.execute(`
      SELECT b.booking_id AS id, b.booking_code AS bookingCode,
             b.status, b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,
             b.expected_arrival_at AS expectedArrivalAt,
             b.hold_expires_at AS holdExpiresAt,
             CAST(b.deposit_rate AS CHAR) AS depositRate,
             CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,
             CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,
             CAST(b.total_snapshot AS CHAR) AS total,
             b.created_at AS createdAt, b.updated_at AS updatedAt,
             CASE
               WHEN b.status = 'PENDING_PAYMENT'
                    AND b.hold_expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
               ELSE b.status
             END AS effectiveStatus
      FROM Booking b
      WHERE b.booking_id = ? AND b.customer_id = ?
      LIMIT 1
    `, [bookingId, customerId]);
    const booking = bookingRows[0];
    if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");

    // ── 8 Queries พร้อมกัน (Promise.all) ──
    const [rooms, tours, services, promotions, paymentRows, timeline, review, refunds] = await Promise.all([
      // [1] ห้องในการจอง (ไม่มีข้อมูลห้องจริง → ลูกค้าไม่เห็น room code)
      this.pool.execute(`
        SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId,
               rt.type_name AS roomTypeName, br.guest_count AS guestCount,
               CAST(br.nightly_rate_snapshot AS CHAR) AS nightlyRate,
               CAST(br.net_amount AS CHAR) AS netAmount
        FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id = br.room_type_id
        WHERE br.booking_id = ? ORDER BY br.booking_room_id
      `, [bookingId]).then(([rows]) => rows),
      // [2] ทัวร์ที่จอง (แยกรายคน ไม่ group เหมือน getStaff)
      this.pool.execute(`
        SELECT tr.tour_reservation_id AS id, tr.participant_name AS participantName,
               tr.tour_round_id AS roundId, s.name,
               JSON_UNQUOTE(JSON_EXTRACT(s.schedule_json, '$.location')) AS location,
               DATE_FORMAT(round_data.tour_date, '%Y-%m-%d') AS tourDate,
               TIME_FORMAT(round_data.start_time, '%H:%i:%s') AS startTime,
               tr.status, 1 AS quantity,
               CAST(tr.unit_price_snapshot AS CHAR) AS amount
        FROM TourReservation tr
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id
        JOIN Service s ON s.service_id = round_data.service_id
        WHERE tr.booking_id = ? AND tr.status <> 'CANCELLED'
        ORDER BY round_data.tour_date, round_data.start_time, tr.tour_reservation_id
      `, [bookingId]).then(([rows]) => rows.map((row) => ({
        ...row, id: Number(row.id), roundId: Number(row.roundId), quantity: Number(row.quantity)
      }))),
      // [3] บริการ (อาหารเช้า, ฟิตเนส, ซาวน่า)
      this.pool.execute(`
        SELECT bs.booking_service_id AS id, bs.service_id AS serviceId,
               s.name, s.service_kind AS serviceKind, bs.status,
               su.booking_room_id AS bookingRoomId, su.usage_date AS usageDate,
               TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,
               CAST(CASE WHEN s.service_kind IN ('FITNESS', 'SAUNA')
                 THEN s.default_rate ELSE su.unit_price_snapshot END AS CHAR) AS unitPrice,
               su.quantity,
               CAST(CAST(CASE WHEN su.service_usage_id = (
                 SELECT MIN(first_usage.service_usage_id) FROM ServiceUsage first_usage
                 WHERE first_usage.booking_service_id = bs.booking_service_id
                   AND first_usage.status = 'ACTIVE'
               ) THEN (
                 SELECT COALESCE(SUM(charged.unit_price_snapshot * charged.quantity), 0)
                 FROM ServiceUsage charged
                 WHERE charged.booking_service_id = bs.booking_service_id
                   AND (charged.status = 'PASS_CHARGE'
                     OR (charged.status = 'ACTIVE' AND charged.unit_price_snapshot > 0))
               ) ELSE 0 END AS DECIMAL(12,2)) AS CHAR) AS amount
        FROM BookingService bs
        JOIN Service s ON s.service_id = bs.service_id
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id
        WHERE bs.booking_id = ? AND su.status = 'ACTIVE'
        ORDER BY bs.booking_service_id, su.usage_date, su.booking_room_id
      `, [bookingId]).then(([rows]) => rows),
      // [4] โปรโมชั่นที่ใช้ (พร้อมข้อมูล snapshot: ลดกี่%, ยอดก่อน/หลังลด)
      this.pool.execute(`
        SELECT bp.sequence_no AS sequence, p.code,
               CAST(bp.percent_snapshot AS CHAR) AS percent,
               CAST(bp.base_amount_before AS CHAR) AS baseBefore,
               CAST(bp.discount_amount AS CHAR) AS discountAmount,
               CAST(bp.base_amount_after AS CHAR) AS baseAfter
        FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id
        WHERE bp.booking_id = ? ORDER BY bp.sequence_no
      `, [bookingId]).then(([rows]) => rows),
      // [5] ยอดชำระเงินรวม (SUM เฉพาะ Payment ที่สถานะ VERIFIED/COMPLETED/APPROVED)
      this.pool.execute(`
        SELECT COALESCE(SUM(CASE
                 WHEN direction = 'IN' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN amount
                 WHEN direction = 'OUT' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN -amount
                 ELSE 0 END), 0) AS paid
        FROM Payment WHERE booking_id = ?
      `, [bookingId]).then(([rows]) => rows),
      // [6] Timeline (ประวัติ action จาก AuditLog → แสดงให้ลูกค้าเห็นว่าเกิดอะไรขึ้นบ้าง)
      this.pool.execute(`
        SELECT action, reason, created_at AS createdAt
        FROM AuditLog
        WHERE entity_type = 'Booking' AND entity_id = ?
        ORDER BY audit_log_id
      `, [bookingId]).then(([rows]) => rows),
      // [7] รีวิวของลูกค้า (ถ้ามี → 1 รีวิวต่อ 1 การจอง)
      this.pool.execute(`
        SELECT review_id AS id, rating, content, status, created_at AS createdAt
        FROM Review WHERE booking_id = ? LIMIT 1
      `, [bookingId]).then(([rows]) => rows[0] ?? null), // ถ้าไม่มีรีวิว → null
      // [8] คำขอคืนเงิน (REFUND_REQUEST) → แสดงสถานะ: รออนุมัติ/อนุมัติแล้ว/ปฏิเสธ
      this.pool.execute(`
        SELECT payment_id AS id, related_payment_id AS sourcePaymentId,
               CAST(amount AS CHAR) AS amount, status, request_reason AS reason,
               requested_at AS requestedAt, approved_at AS approvedAt,
               rejection_reason AS rejectionReason, processed_at AS processedAt
        FROM Payment
        WHERE booking_id = ? AND transaction_type = 'REFUND_REQUEST'
        ORDER BY requested_at DESC, payment_id DESC
      `, [bookingId]).then(([rows]) => rows.map(row => ({
        ...row,
        id: Number(row.id),
        sourcePaymentId: Number(row.sourcePaymentId)
      })))
    ]);
    const paidCents = decimalToCents(String(paymentRows[0].paid));
    const totalCents = decimalToCents(booking.total);
    return {
      ...booking,
      rooms,
      services,
      tours,
      promotions,
      payment: {
        paid: centsToDecimal(paidCents),
        total: booking.total,
        outstanding: centsToDecimal(Math.max(0, totalCents - paidCents))
      },
      review,
      refunds,
      timeline
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: cancelMine
  // หน้าที่: ลูกค้ายกเลิกการจองตัวเอง
  // เงื่อนไข: สถานะต้องเป็น PENDING_PAYMENT / PAYMENT_REVIEW / CONFIRMED / LATE_ARRIVAL
  //          และต้องยกเลิกก่อนวันเช็คอิน (ไม่ใช่วันเช็คอินหรือหลังจากนั้น)
  // ─────────────────────────────────────────────────────────────────
  async cancelMine(bookingId, customerId, reason) {
    return this.#customerTransition(bookingId, customerId, async (connection, before) => {
      // ถ้ายกเลิกแล้ว → คืนสถานะปัจจุบัน (idempotent)
      if (before.status === "CANCELLED") return transitionResponse(before);
      // ตรวจสอบสถานะ: ยกเลิกได้เฉพาะสถานะที่กำหนด
      if (!["PENDING_PAYMENT", "PAYMENT_REVIEW", "CONFIRMED", "LATE_ARRIVAL"].includes(before.status)) {
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Booking can no longer be cancelled");
      }
      // ตรวจสอบวันที่: ต้องยกเลิกก่อนวันเช็คอิน (เวลา Bangkok timezone)
      if (before.checkIn <= bangkokDate(new Date())) {
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Booking can only be cancelled before arrival day");
      }
      // ถ้ากำลังรอตรวจสอบการชำระเงิน → ล็อค Payment ที่รอตรวจ (เพื่อบันทึกใน audit)
      const [pendingPayments] = before.status === "PAYMENT_REVIEW"
        ? await connection.execute(`
            SELECT payment_id AS id FROM Payment
            WHERE booking_id = ? AND status = 'SUBMITTED'
              AND transaction_type IN ('PAYMENT', 'DEPOSIT', 'FULL_PAYMENT')
            ORDER BY payment_id FOR UPDATE
          `, [bookingId])
        : [[]]; // ถ้าไม่ใช่ PAYMENT_REVIEW → ไม่มี pending payments

      // เปลี่ยนสถานะเป็น CANCELLED
      await connection.execute(`
        UPDATE Booking
        SET status = 'CANCELLED', status_changed_at = CURRENT_TIMESTAMP
        WHERE booking_id = ?
      `, [bookingId]);
      const after = { ...transitionResponse(before), status: "CANCELLED" };
      await writeAudit(connection, {
        entityType: "Booking",
        entityId: bookingId,
        action: "BOOKING_CANCELLED",
        actor: { type: "customer", id: customerId },
        before: transitionResponse(before),
        after: {
          ...after,
          pendingPaymentIds: pendingPayments.map(payment => Number(payment.id))
        },
        reason
      });
      return after;
    });
  }

  // ─────────────────────────────────────────────────────────────────
  // METHOD: cancelUnpaidAsStaff
  // หน้าที่: พนักงานยกเลิกการจองที่ยังไม่ชำระเงินเลย
  // เงื่อนไข: สถานะต้องเป็น PENDING_PAYMENT + ไม่มี Payment record ใดๆ
  // ใช้เมื่อ: ลูกค้าจองแล้วไม่มาจ่ายเงิน พนักงานจึงยกเลิกให้
  // ─────────────────────────────────────────────────────────────────
  async cancelUnpaidAsStaff(bookingId, employeeId) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      // ล็อค Booking row (FOR UPDATE) → ป้องกันการแก้ไขพร้อมกัน
      const [bookingRows] = await connection.execute(`
        SELECT booking_id AS id, booking_code AS bookingCode, status
        FROM Booking WHERE booking_id = ? FOR UPDATE
      `, [bookingId]);
      const booking = bookingRows[0];
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
      // ต้องเป็น PENDING_PAYMENT เท่านั้น
      if (booking.status !== "PENDING_PAYMENT") {
        throw new ApiError(409, "BOOKING_NOT_WAITING_FOR_PAYMENT", "Only unpaid bookings can be cancelled by staff");
      }
      // ตรวจสอบว่าไม่มี Payment record ใดๆ เลย (ถ้ามี → ต้องใช้ cancelMine หรือกระบวนการอื่น)
      const [payments] = await connection.execute(
        "SELECT payment_id FROM Payment WHERE booking_id = ? LIMIT 1 FOR UPDATE",
        [bookingId]
      );
      if (payments.length) {
        throw new ApiError(409, "BOOKING_HAS_PAYMENT", "This booking has payment history and cannot use unpaid cancellation");
      }
      await connection.execute(`
        UPDATE Booking SET status = 'CANCELLED', status_changed_at = CURRENT_TIMESTAMP
        WHERE booking_id = ?
      `, [bookingId]);
      const after = { id: Number(booking.id), bookingCode: booking.bookingCode, status: "CANCELLED" };
      await writeAudit(connection, {
        entityType: "Booking", entityId: bookingId,
        action: "STAFF_BOOKING_CANCELLED_UNPAID",
        actor: { type: "employee", id: employeeId },
        before: { bookingCode: booking.bookingCode, status: booking.status },
        after,
        reason: "พนักงานยกเลิกการจองก่อนลูกค้าส่งหลักฐานชำระเงิน"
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

  // ─────────────────────────────────────────────────────────────────
  // METHOD: declareLateArrival
  // หน้าที่: ลูกค้าแจ้งว่าจะมาถึงสาย
  // เงื่อนไข: สถานะต้องเป็น CONFIRMED → เปลี่ยนเป็น LATE_ARRIVAL
  //          วันที่คาดว่าจะมาถึงต้องอยู่ในช่วงเข้าพัก (checkIn ≤ arrival < checkOut)
  // ─────────────────────────────────────────────────────────────────
  async declareLateArrival(bookingId, customerId, expectedArrivalAt) {
    return this.#customerTransition(bookingId, customerId, async (connection, before) => {
      const requestedDate = bangkokDate(expectedArrivalAt); // แปลงเป็นวันที่ในเวลา Bangkok
      // ตรวจสอบ: วันที่คาดว่ามาถึงต้องอยู่ในช่วงเข้าพัก
      if (requestedDate < before.checkIn || requestedDate >= before.checkOut) {
        throw new ApiError(400, "ARRIVAL_OUTSIDE_STAY", "Expected arrival must be inside the booked stay");
      }
      if (before.status === "LATE_ARRIVAL") return transitionResponse(before); // แจ้งแล้ว → idempotent
      if (before.status !== "CONFIRMED") { // ต้อง CONFIRMED เท่านั้นถึงจะแจ้งมาสายได้
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Only a confirmed booking can declare late arrival");
      }
      await connection.execute(`
        UPDATE Booking
        SET status = 'LATE_ARRIVAL', expected_arrival_at = ?,
            status_changed_at = CURRENT_TIMESTAMP
        WHERE booking_id = ?
      `, [expectedArrivalAt, bookingId]);
      const after = {
        ...transitionResponse(before),
        status: "LATE_ARRIVAL",
        expectedArrivalAt
      };
      await writeAudit(connection, {
        entityType: "Booking",
        entityId: bookingId,
        action: "LATE_ARRIVAL_DECLARED",
        actor: { type: "customer", id: customerId },
        before: transitionResponse(before),
        after
      });
      return after;
    });
  }

  // ─────────────────────────────────────────────────────────────────
  // PRIVATE METHOD: #customerTransition
  // หน้าที่: Template สำหรับ cancelMine และ declareLateArrival
  // ขั้นตอน: เปิด transaction → ล็อค Booking (FOR UPDATE) → เรียก callback → commit/rollback
  // ทำไมมี method นี้? → เพื่อไม่ต้องเขียน transaction boilerplate ซ้ำ
  // ─────────────────────────────────────────────────────────────────
  async #customerTransition(bookingId, customerId, transition) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(`
        SELECT booking_id AS id, booking_code AS bookingCode, status,
               DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,
               DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut,
               expected_arrival_at AS expectedArrivalAt,
               hold_expires_at AS holdExpiresAt
        FROM Booking
        WHERE booking_id = ? AND customer_id = ?
        FOR UPDATE
      `, [bookingId, customerId]);
      const before = rows[0];
      if (!before) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");
      const result = await transition(connection, before);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

// ═══════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS (ฟังก์ชันช่วยที่ใช้ภายในไฟล์นี้เท่านั้น)
// ═══════════════════════════════════════════════════════════════════

// ── transitionResponse: แปลง DB row → response object มาตรฐาน ──
// ใช้ใน cancelMine, declareLateArrival เพื่อส่ง before/after ใน audit log
function transitionResponse(row) {
  return {
    id: Number(row.id),
    bookingCode: row.bookingCode,
    status: row.status,
    checkIn: row.checkIn,
    checkOut: row.checkOut,
    expectedArrivalAt: row.expectedArrivalAt,
    holdExpiresAt: row.holdExpiresAt
  };
}

// ── bangkokDate: แปลง Date object → string "YYYY-MM-DD" ในเวลา Bangkok ──
// ใช้ "en-CA" format เพราะให้ผลลัพธ์เป็น YYYY-MM-DD (เหมือน MySQL DATE format)
// ทำไมต้องแปลง? → เซิร์ฟเวอร์อาจอยู่ timezone อื่น แต่โรงแรมอยู่ไทย ต้องใช้เวลาไทย
function bangkokDate(value) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(value);
}

// ── assignPhysicalRooms: จับคู่ห้องจริง (เฉพาะ Walk-in) ──
// ตรวจสอบ 4 อย่าง:
//   1. ผู้ assign ต้องเป็นพนักงาน
//   2. ห้องจริงต้องไม่ซ้ำกัน
//   3. ประเภทห้องจริงต้องตรงกับที่จอง
//   4. ห้องต้องว่าง + ไม่มีการจองซ้อนในช่วงวันเดียวกัน
async function assignPhysicalRooms(connection, bookingRooms, roomAssignments, input, actor) {
  const requested = roomAssignments.filter((roomId) => roomId != null); // กรอง null ออก
  if (requested.length === 0) return; // ไม่มีการ assign → จบ (กรณีจองออนไลน์)

  // Validation 1: ต้องเป็นพนักงาน + จำนวนห้องต้องตรงกัน
  if (actor.type !== "employee" || roomAssignments.length !== bookingRooms.length) {
    throw new ApiError(400, "ROOM_ASSIGNMENT_INVALID", "Physical room assignments are invalid");
  }
  // Validation 2: ห้องจริงต้องไม่ซ้ำกัน (ไม่จองห้องเดียวกัน 2 ครั้ง)
  if (new Set(requested).size !== requested.length) {
    throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "A physical room cannot be assigned twice");
  }

  // ล็อคห้องจริงที่เลือก (เรียง ID เพื่อป้องกัน deadlock)
  const lockIds = [...requested].sort((left, right) => left - right);
  const placeholders = lockIds.map(() => "?").join(", ");
  const [roomRows] = await connection.execute(`
    SELECT room_id AS id, room_type_id AS roomTypeId, current_status AS status
    FROM Room WHERE room_id IN (${placeholders}) ORDER BY room_id FOR UPDATE
  `, lockIds);
  const physicalRooms = new Map(roomRows.map((room) => [Number(room.id), {
    id: Number(room.id),
    roomTypeId: Number(room.roomTypeId),
    status: room.status
  }]));
  // วนลูปแต่ละห้อง → ตรวจสอบและ INSERT RoomAssignment
  for (let index = 0; index < roomAssignments.length; index += 1) {
    const roomId = roomAssignments[index];
    if (roomId == null) continue; // ข้ามถ้าไม่ได้ assign
    const physicalRoom = physicalRooms.get(roomId);
    const bookingRoom = bookingRooms[index];

    // Validation 3: ประเภทห้องจริงต้องตรงกับที่จอง
    if (!physicalRoom || physicalRoom.roomTypeId !== bookingRoom.roomTypeId) {
      throw new ApiError(400, "ROOM_ASSIGNMENT_INVALID", "Assigned room does not match the selected room type");
    }
    // Validation 4a: สถานะห้องจริงต้องเป็น AVAILABLE
    if (physicalRoom.status !== "AVAILABLE") {
      throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room is not currently available");
    }

    // Validation 4b: ตรวจสอบว่าห้องจริงไม่มีการจองซ้อนในช่วงวันเดียวกัน
    const [[overlap]] = await connection.execute(`
      SELECT COUNT(*) AS count
      FROM RoomAssignment ra
      JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id
      JOIN Booking b ON b.booking_id = br.booking_id
      WHERE ra.room_id = ?
        AND ra.effective_from < ?
        AND COALESCE(ra.effective_to, '9999-12-31 23:59:59') > ?
        AND b.status IN ('CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')
    `, [roomId, input.checkOut, input.checkIn]);
    if (Number(overlap.count) > 0) {
      throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room is already occupied for this stay");
    }
    await connection.execute(`
      INSERT INTO RoomAssignment
        (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)
      VALUES (?, ?, ?, ?, ?, 'Walk-in assignment')
    `, [bookingRoom.id, roomId, actor.id, input.checkIn, input.checkOut]);
  }
}

// ── resolveWalkInCustomer: หาหรือสร้างลูกค้าสำหรับ Walk-in ──
// 3 กรณี:
//   1. ส่ง customerId มา → ตรวจว่ามีอยู่จริง → ใช้ ID นั้น
//   2. ส่งข้อมูลลูกค้าใหม่มา → ค้นหาจากเลขเอกสาร → ถ้าเจอ ใช้ ID เดิม
//   3. ค้นไม่เจอ → สร้างลูกค้าใหม่ (member_status = 'WALK_IN', ไม่มี password)
async function resolveWalkInCustomer(connection, { customerId, customer }, employeeId) {
  // ล็อคเพื่อ serialization (ป้องกันสร้าง customer ซ้ำพร้อมกัน)
  await connection.execute("SELECT service_id FROM Service WHERE service_id = 1 FOR UPDATE");
  if (customerId) { // กรณี 1: ส่ง customerId มาตรง
    const [rows] = await connection.execute(
      "SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",
      [customerId]
    );
    if (!rows[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");
    return Number(rows[0].id);
  }
  // กรณี 2: ค้นหาจากประเภทเอกสาร + เลขเอกสาร (เช่น บัตรประชาชน, หนังสือเดินทาง)
  const [existing] = await connection.execute(`
    SELECT customer_id AS id FROM Customer
    WHERE identity_type = ? AND identity_number = ? AND active = TRUE
    ORDER BY customer_id LIMIT 1 FOR UPDATE
  `, [customer.identityType, customer.identityNumber]);
  if (existing[0]) return Number(existing[0].id); // เจอ → ใช้ ID เดิม

  // กรณี 3: ไม่เจอ → สร้างลูกค้าใหม่
  try {
    const [result] = await connection.execute(`
      INSERT INTO Customer
        (full_name, email, phone, identity_type, identity_number,
         password_hash, member_status, registered_at, active)
      VALUES (?, ?, ?, ?, ?, NULL, 'WALK_IN', NULL, TRUE)
    `, [
      customer.fullName,
      customer.email,
      customer.phone,
      customer.identityType,
      customer.identityNumber
    ]);
    await writeAudit(connection, {
      entityType: "Customer",
      entityId: result.insertId,
      action: "WALK_IN_CREATED",
      actor: { type: "employee", id: employeeId },
      after: { ...customer, id: Number(result.insertId), memberStatus: "WALK_IN" }
    });
    return Number(result.insertId);
  } catch (error) {
    // ถ้า email ซ้ำ (UNIQUE constraint) → แจ้งลูกค้า
    if (error?.code === "ER_DUP_ENTRY") {
      throw new ApiError(409, "CUSTOMER_EMAIL_IN_USE", "Customer email is already in use");
    }
    throw error;
  }
}

// ── lockPromotions: ล็อคและตรวจสอบโค้ดส่วนลด ──
// ตรวจว่า: active = TRUE, ยังอยู่ในช่วงวันที่ที่ใช้ได้, จำนวนโค้ดที่เจอ = จำนวนที่ส่งมา
// ถ้าโค้ดใดไม่ถูกต้องหรือหมดอายุ → error
async function lockPromotions(connection, codes) {
  if (codes.length === 0) return [];
  const placeholders = codes.map(() => "?").join(", ");
  const [rows] = await connection.execute(`
    SELECT promotion_id AS id, UPPER(code) AS code,
           CAST(discount_percent AS CHAR) AS percent, priority
    FROM Promotion
    WHERE UPPER(code) IN (${placeholders})
      AND active = TRUE
      AND (valid_from IS NULL OR valid_from <= CURRENT_TIMESTAMP)
      AND (valid_until IS NULL OR valid_until > CURRENT_TIMESTAMP)
    ORDER BY priority, promotion_id
    FOR UPDATE
  `, codes);
  if (rows.length !== codes.length) {
    throw new ApiError(400, "PROMOTION_INVALID", "One or more promotion codes are invalid or unavailable");
  }
  return rows.map((row) => ({
    id: Number(row.id),
    code: row.code,
    percent: row.percent,
    priority: Number(row.priority)
  }));
}

// ── countRequestedRooms: นับจำนวนห้องที่ต้องการ แยกตามประเภท ──
// input: [{roomTypeId: 1}, {roomTypeId: 1}, {roomTypeId: 3}]
// output: Map { 1 → 2, 3 → 1 } (Deluxe 2 ห้อง, Suite 1 ห้อง)
function countRequestedRooms(rooms) {
  const result = new Map();
  for (const room of rooms) {
    result.set(room.roomTypeId, (result.get(room.roomTypeId) ?? 0) + 1);
  }
  return result;
}

// ── lockRoomTypes: ล็อคและดึงข้อมูลประเภทห้อง (ราคา, ความจุ) ──
// FOR UPDATE → ป้องกันคนอื่นแก้ไขราคาระหว่างที่กำลังจอง
async function lockRoomTypes(connection, typeIds) {
  const placeholders = typeIds.map(() => "?").join(", ");
  const [rows] = await connection.execute(`
    SELECT room_type_id AS id, capacity,
           CAST(price_per_night AS CHAR) AS pricePerNight,
           CAST(breakfast_daily_rate AS CHAR) AS breakfastDailyRate
    FROM RoomType
    WHERE room_type_id IN (${placeholders})
    ORDER BY room_type_id
    FOR UPDATE
  `, typeIds);
  return new Map(rows.map((row) => [Number(row.id), { ...row, id: Number(row.id), capacity: Number(row.capacity) }]));
}

// ── lockInventoryRooms: ล็อคห้องจริงทั้งหมดในประเภทที่เกี่ยวข้อง ──
// ไม่ได้ดึงข้อมูล แค่ล็อค → ป้องกัน 2 คนจองห้องเดียวกันพร้อมกัน
async function lockInventoryRooms(connection, typeIds) {
  const placeholders = typeIds.map(() => "?").join(", ");
  await connection.execute(`
    SELECT room_id
    FROM Room
    WHERE room_type_id IN (${placeholders})
    ORDER BY room_id
    FOR UPDATE
  `, typeIds);
}

// ── validateRoomSelections: ตรวจสอบจำนวนแขกไม่เกินความจุของห้อง ──
function validateRoomSelections(rooms, roomTypes) {
  for (const room of rooms) {
    const roomType = roomTypes.get(room.roomTypeId);
    if (!roomType) throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");
    if (room.guestCount > roomType.capacity) {
      throw new ApiError(400, "ROOM_CAPACITY_EXCEEDED", "Guest count exceeds room capacity");
    }
  }
}

// ── ensureInventory: ตรวจสอบว่าห้องว่างเพียงพอ ──
// สูตร: ห้องว่าง = ห้องทั้งหมด - ห้องที่จองแล้ว - ห้องที่ปิด/รอทำความสะอาด
// ห้องที่จองแล้ว = BookingRoom ที่ช่วงวันซ้อนกัน + สถานะไม่ใช่ CANCELLED
// ห้องที่ปิด = ROOM_CLOSED event ที่ยังไม่ REOPENED + CLEANING_QUEUED ที่ยังไม่ COMPLETED
async function ensureInventory(connection, input, requestedByType, roomTypes) {
  for (const [roomTypeId, requested] of requestedByType) {
    // Query 1 ใน 1: นับห้องทั้งหมด, ห้องที่จองแล้ว, ห้องที่ปิด ใน 1 query (3 subqueries)
    const [[inventory]] = await connection.execute(`
      SELECT
        -- [A] จำนวนห้องจริงทั้งหมดในประเภทนี้
        (SELECT COUNT(*) FROM Room WHERE room_type_id = ?) AS totalRooms,
        -- [B] จำนวนห้องที่ถูกจองแล้วในช่วงวันที่ซ้อนกัน
        -- นับเฉพาะ: PENDING_PAYMENT (ยังไม่หมดเวลา) + PAYMENT_REVIEW + CONFIRMED + CHECKED_IN + LATE_ARRIVAL
        (SELECT COUNT(*)
         FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id
         WHERE br.room_type_id = ?
           AND b.check_in_date < ? AND b.check_out_date > ?
           AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)
                OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL'))) AS reservedRooms,
        -- [C] จำนวนห้องที่ใช้ไม่ได้ (ปิดหรือรอทำความสะอาด)
        (SELECT COUNT(DISTINCT blocked.room_id)
         FROM (
           -- C1: ห้องที่ถูกปิด (ROOM_CLOSED) และยังไม่ถูกเปิดใหม่ (ROOM_REOPENED)
           SELECT close_event.room_id
           FROM RoomEvent close_event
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
           -- C2: ห้องที่รอทำความสะอาด (CLEANING_QUEUED) และยังไม่เสร็จ (CLEANING_COMPLETED)
           SELECT queued.room_id
           FROM RoomEvent queued
           WHERE queued.event_type = 'CLEANING_QUEUED'
             AND NOT EXISTS (
               SELECT 1 FROM RoomEvent done
               WHERE done.related_event_id = queued.room_event_id
                 AND done.event_type = 'CLEANING_COMPLETED'
             )
         ) blocked
         JOIN Room blocked_room ON blocked_room.room_id = blocked.room_id
         WHERE blocked_room.room_type_id = ?) AS blockedRooms
    `, [
      roomTypeId,
      roomTypeId,
      input.checkOut,
      input.checkIn,
      input.checkOut,
      input.checkIn,
      input.checkIn,
      roomTypeId
    ]);
    // คำนวณห้องว่าง = ทั้งหมด - จองแล้ว - ปิด/รอทำความสะอาด
    const available = Number(inventory.totalRooms)
      - Number(inventory.reservedRooms)
      - Number(inventory.blockedRooms);
    if (available < requested) { // ห้องว่างไม่พอ → error
      throw new ApiError(409, "ROOM_INVENTORY_UNAVAILABLE", "Requested room inventory is no longer available", {
        roomTypeId,
        available: Math.max(0, available),
        requested
      });
    }
    if (!roomTypes.has(roomTypeId)) {
      throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");
    }
  }
}

// ── calculateBooking: คำนวณราคาทั้งหมดของการจอง ──
// ขั้นตอน:
//   1. รวมค่าห้อง = ราคาต่อคืน × จำนวนคืน (ทุกห้อง)
//   2. รวมค่าบริการ = ค่าอาหารเช้า × จำนวนวัน (ทุกห้อง)
//   3. คำนวณส่วนลดแบบ "stacked" (โปรฯ ตัวที่ 2 ลดจากยอดหลังโปรฯ ตัวที่ 1)
//   4. ยอดรวม = ค่าห้อง(หลังลด) + ค่าบริการ
//   5. ยอดที่ต้องจ่าย = ยอดรวม × อัตราเงินมัดจำ
function calculateBooking(input, roomTypes, promotionRecords) {
  // ── ขั้น 1-2: รวมค่าห้องและค่าบริการ ──
  let roomSubtotalCents = 0;    // ค่าห้องรวม (สตางค์)
  let serviceSubtotalCents = 0; // ค่าบริการรวม (สตางค์)
  for (const room of input.rooms) {
    const roomType = roomTypes.get(room.roomTypeId);
    // ค่าห้อง += ราคาต่อคืน × จำนวนคืน
    roomSubtotalCents = addMoney(
      roomSubtotalCents,
      multiplyMoney(decimalToCents(roomType.pricePerNight), input.nights)
    );
    // ค่าอาหารเช้า += ราคาอาหารเช้าต่อวัน × จำนวนวันที่เลือก
    serviceSubtotalCents = addMoney(
      serviceSubtotalCents,
      multiplyMoney(decimalToCents(roomType.breakfastDailyRate), input.breakfastDates.length)
    );
  }

  // ── ขั้น 3: คำนวณส่วนลดแบบ Stacked ──
  // ตัวอย่าง: ค่าห้อง 10,000 → โปรฯ 10% ลด 1,000 เหลือ 9,000 → โปรฯ 20% ลด 1,800 เหลือ 7,200
  let discountedRoomCents = roomSubtotalCents; // เริ่มจากค่าห้องเต็ม
  const promotions = promotionRecords.map((promotion, index) => {
    const baseBeforeCents = discountedRoomCents; // ยอดก่อนลดของโปรฯ นี้
    const discountCents = Math.min(
      baseBeforeCents,
      percentageOfCents(baseBeforeCents, promotion.percent) // คำนวณเปอร์เซ็นต์ลด
    ); // Math.min → ป้องกันลดมากกว่ายอดคงเหลือ
    discountedRoomCents -= discountCents; // หักส่วนลดออก
    return {
      id: promotion.id,
      code: promotion.code,
      sequence: index + 1,                        // ลำดับที่ใช้
      percent: promotion.percent,                  // เปอร์เซ็นต์
      baseBefore: centsToDecimal(baseBeforeCents), // ยอดก่อนลด
      discountAmount: centsToDecimal(discountCents),// จำนวนเงินที่ลด
      baseAfter: centsToDecimal(discountedRoomCents) // ยอดหลังลด
    };
  });

  // ── ขั้น 4-5: คำนวณยอดรวมและยอดที่ต้องจ่าย ──
  const discountTotalCents = roomSubtotalCents - discountedRoomCents; // ส่วนลดรวม
  const totalCents = addMoney(discountedRoomCents, serviceSubtotalCents); // ยอดรวม = ค่าห้อง(หลังลด) + ค่าบริการ

  // อัตราเงินมัดจำ: ชำระเต็ม = 100%, หลายห้อง = 40%, ห้องเดียว = 20%
  const depositRate = input.paymentChoice === "full"
    ? "100.00"
    : input.rooms.length > 1 ? "40.00" : "20.00";

  return {
    roomSubtotalCents,
    serviceSubtotalCents,
    discountTotalCents,
    totalCents,
    depositRate,
    paymentDueCents: totalCents === 0
      ? 0
      : Math.max(1, percentageOfCents(totalCents, depositRate)), // ยอดจ่าย ≥ 1 สตางค์ (ไม่เป็น 0)
    promotions
  };
}

// ═══════════════════════════════════════════════════════════════════
// UTILITY: ฟังก์ชันคำนวณเงินแบบปลอดภัย
// ใช้ BigInt เพื่อป้องกัน integer overflow (Number.MAX_SAFE_INTEGER = 9,007,199,254,740,991)
// ═══════════════════════════════════════════════════════════════════

// ── multiplyMoney: คูณจำนวนเงิน (สตางค์ × จำนวน) ──
// ตัวอย่าง: 150000 (1,500 บาท) × 3 คืน = 450000 (4,500 บาท)
function multiplyMoney(cents, quantity) {
  const result = BigInt(cents) * BigInt(quantity); // ใช้ BigInt เพื่อกันล้น
  if (result > BigInt(MAX_MONEY_CENTS)) amountTooLarge(); // เกินขีดจำกัด → error
  return Number(result); // แปลงกลับเป็น Number (ปลอดภัยเพราะตรวจแล้ว)
}

// ── addMoney: บวกจำนวนเงิน ──
function addMoney(left, right) {
  const result = BigInt(left) + BigInt(right);
  if (result > BigInt(MAX_MONEY_CENTS)) amountTooLarge();
  return Number(result);
}

// ── amountTooLarge: โยน error เมื่อจำนวนเงินเกินขีดจำกัด ──
function amountTooLarge() {
  throw new ApiError(400, "BOOKING_AMOUNT_TOO_LARGE", "Booking amount exceeds the supported limit");
}

// ── createBookingCode: สร้างรหัสการจองแบบไม่ซ้ำ ──
// รูปแบบ: TKC-{timestamp_base36}-{random_6_hex}
// ตัวอย่าง: TKC-M1KZXBC-3D4E5F
// timestamp_base36 = เวลาปัจจุบัน (ms) แปลงเป็นเลขฐาน 36 → สั้นลงแต่ยังไม่ซ้ำ
// random = 3 bytes สุ่ม = 6 ตัวอักษร hex → ป้องกันซ้ำในกรณีเวลาเดียวกัน
function createBookingCode() {
  const time = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `TKC-${time}-${random}`;
}
