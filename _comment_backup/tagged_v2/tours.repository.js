import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents } from "../bookings/money.js";  // นำเข้าตัวแปลงเงิน สตางค์ ↔ ทศนิยม
import { randomUUID } from "node:crypto";  // นำเข้าตัวสร้างรหัสสุ่ม UUID (ใช้ทำรหัสผู้เข้าร่วมทัวร์)

export class ToursRepository {  // คลาสจัดการรอบทัวร์และการจองทัวร์ (ตาราง TourRound, TourReservation)
  constructor(pool) { this.pool = pool; }  // รับ connection pool แล้วเก็บไว้

  async listRounds({ from, to }) {  // ดึงรอบทัวร์ที่เปิดอยู่ในช่วงวันที่ from ถึง to
    await this.ensureScheduledRounds(from, to);  // สร้างรอบทัวร์อัตโนมัติตามตารางเวลาก่อน (ถ้ายังไม่มี)
    const [rows] = await this.pool.execute(`/* [REQ-09 / BR-46, BR-48] */  -- ดึงรอบทัวร์พร้อมจำนวนที่นั่งคงเหลือ
      SELECT tr.tour_round_id AS id, tr.service_id AS serviceId, s.name,  -- รหัสรอบ รหัสบริการ และชื่อทัวร์
             DATE_FORMAT(tr.tour_date, '%Y-%m-%d') AS tourDate,  -- วันที่ทัวร์ในรูปแบบ YYYY-MM-DD
             TIME_FORMAT(tr.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่มในรูปแบบ HH:MM:SS
             tr.capacity, tr.status, CAST(s.default_rate AS CHAR) AS baseRate,  -- ความจุ สถานะ และราคาฐาน
             tr.capacity - (  -- ที่นั่งคงเหลือ = ความจุ ลบ
               SELECT COUNT(*) FROM TourReservation reservation  -- จำนวนการจองทัวร์ในรอบนี้
               JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking เพื่อดูสถานะการจอง
               WHERE reservation.tour_round_id = tr.tour_round_id  -- เฉพาะรอบนี้
                 AND reservation.status <> 'CANCELLED'  -- ไม่นับที่ยกเลิก
                 AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- นับการจองที่รอจ่ายและยังไม่หมดเวลาถือ
                   OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))  -- หรือการจองที่ยังมีผล
             ) AS remainingSeats  -- ตั้งชื่อผลลัพธ์ว่า remainingSeats
      FROM TourRound tr JOIN Service s ON s.service_id = tr.service_id  -- จาก TourRound เชื่อมกับ Service
      WHERE tr.tour_date BETWEEN ? AND ? AND tr.status = 'OPEN' AND s.active = TRUE AND s.visible = TRUE  -- ในช่วงวันที่ที่ขอ เฉพาะรอบเปิด และทัวร์ที่เปิดใช้และแสดงผล
      ORDER BY tr.tour_date, tr.start_time, tr.tour_round_id  -- เรียงตามวัน เวลา และรหัส
    `, [from, to]);  // ส่ง from และ to เข้าไป
    return rows.map(roundRecord);  // แปลงแต่ละแถวแล้วส่งกลับ
  }  // จบ method listRounds

  async ensureScheduledRounds(from, to) {  // สร้างรอบทัวร์ล่วงหน้าตามตารางเวลาของแต่ละทัวร์
    const [services] = await this.pool.execute(`/* [REQ-09 / BR-46, BR-47] */  -- ดึงทัวร์ที่มีตารางเวลา
      SELECT service_id AS id, schedule_json AS schedule  -- รหัสและตารางเวลา (JSON)
      FROM Service  -- จากตาราง Service
      WHERE service_kind = 'TOUR' AND active = TRUE AND visible = TRUE  -- เฉพาะประเภท TOUR ที่เปิดใช้และแสดงผล
        AND schedule_json IS NOT NULL  -- และต้องมีตารางเวลา
      ORDER BY service_id  -- เรียงตามรหัส
    `);  // จบ query
    const values = [];  // รายการรอบที่จะเพิ่ม
    for (const service of services) {  // วนทีละทัวร์
      const schedule = typeof service.schedule === "string" ? JSON.parse(service.schedule) : service.schedule;  // แปลงตารางเวลาจากข้อความเป็น object (ถ้ายังเป็นข้อความ)
      if (!Array.isArray(schedule?.times) || !Number.isSafeInteger(schedule.capacity)) continue;  // ถ้าไม่มีรายการเวลาหรือความจุไม่ถูกต้อง ข้ามทัวร์นี้
      for (const date of dateRange(from, to)) {  // วนทุกวันในช่วงที่ขอ
        for (const startTime of schedule.times) {  // วนทุกเวลาเริ่มในตารางเวลา
          values.push([Number(service.id), date, normalizeTime(startTime), schedule.capacity]);  // เพิ่มข้อมูลรอบ [ทัวร์, วันที่, เวลา, ความจุ]
        }  // จบวนเวลา
      }  // จบวนวันที่
    }  // จบวนทัวร์
    if (!values.length) return;  // ถ้าไม่มีรอบที่ต้องเพิ่ม จบเลย
    const placeholders = values.map(() => "(?, ?, ?, ?, 'OPEN', NULL)").join(", ");  // สร้างชุด (?, ?, ?, ?, OPEN, NULL) ตามจำนวนรอบ
    await this.pool.execute(`/* [REQ-09 / BR-47] */  -- เพิ่มรอบทั้งหมดในคำสั่งเดียว
      INSERT IGNORE INTO TourRound  -- INSERT IGNORE = ถ้ารอบนั้นมีอยู่แล้ว (ซ้ำ) ให้ข้ามไป
        (service_id, tour_date, start_time, capacity, status, created_by)  -- คอลัมน์ที่จะบันทึก
      VALUES ${placeholders}  -- ชุดค่าที่สร้างไว้
    `, values.flat());  // แตก array ซ้อนเป็นแถวเดียวเพื่อแทน ?
  }  // จบ method ensureScheduledRounds

  async saveRound(id, input, employeeId) {  // พนักงานสร้างหรือแก้ไขรอบทัวร์
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [services] = await connection.execute("/* [REQ-09 / BR-46] */ SELECT service_id AS id FROM Service WHERE service_id = ? AND service_kind = 'TOUR' AND active = TRUE FOR UPDATE", [input.serviceId]);  // ตรวจว่าทัวร์ที่ระบุมีอยู่จริงและเปิดใช้ พร้อมล็อก
      if (!services[0]) throw new ApiError(404, "TOUR_SERVICE_NOT_FOUND", "Tour service was not found");  // ไม่พบทัวร์ → 404
      let resultId = id; let before = null;  // รหัสรอบที่จะใช้ต่อ และข้อมูลก่อนแก้
      if (id) {  // กรณีแก้ไข
        const existing = await lockRound(connection, id); before = roundRecord(existing);  // ล็อกรอบเดิมและเก็บข้อมูลก่อนแก้
        const [[used]] = await connection.execute("/* [REQ-09 / BR-47, BR-48] */ SELECT COUNT(*) AS count FROM TourReservation WHERE tour_round_id = ? AND status <> 'CANCELLED'", [id]);  // นับจำนวนการจองที่ยังไม่ยกเลิกในรอบนี้
        if (input.capacity < Number(used.count)) throw new ApiError(409, "TOUR_CAPACITY_BELOW_RESERVED", "Capacity cannot be lower than reservations");  // ห้ามตั้งความจุต่ำกว่าจำนวนที่จองไปแล้ว → 409
        await connection.execute("/* [REQ-09 / BR-47] */ UPDATE TourRound SET service_id = ?, tour_date = ?, start_time = ?, capacity = ?, status = ? WHERE tour_round_id = ?", [input.serviceId, input.tourDate, input.startTime, input.capacity, input.status, id]);  // อัปเดตทัวร์ วันที่ เวลา ความจุ และสถานะของรอบ
      } else {  // กรณีสร้างใหม่
        const [result] = await connection.execute("/* [REQ-09 / BR-47] */ INSERT INTO TourRound (service_id, tour_date, start_time, capacity, status, created_by) VALUES (?, ?, ?, ?, ?, ?)", [input.serviceId, input.tourDate, input.startTime, input.capacity, input.status, employeeId]);  // เพิ่มรอบทัวร์ใหม่พร้อมผู้สร้าง
        resultId = Number(result.insertId);  // เอารหัสที่เพิ่งสร้าง
      }  // จบ if/else
      const after = roundRecord(await lockRound(connection, resultId));  // อ่านรอบหลังบันทึก
      await writeAudit(connection, { entityType: "TourRound", entityId: resultId, action: id ? "TOUR_ROUND_UPDATED" : "TOUR_ROUND_CREATED", actor: { type: "employee", id: employeeId }, before, after });  // บันทึกประวัติ (สร้างหรือแก้ไข)
      return after;  // ส่งรอบกลับ
    });  // จบ transaction
  }  // จบ method saveRound

  async add(bookingId, customerId, input) {  // ลูกค้าเพิ่มผู้เข้าร่วมทัวร์ 1 คนในการจองของตัวเอง
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [bookingRows] = await connection.execute(`/* [REQ-09 / BR-26] */  -- อ่านการจองของลูกค้าคนนี้
        SELECT booking_id AS id, status, DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,  -- รหัส สถานะ และวันเช็คอิน
               DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut, hold_expires_at AS holdExpiresAt  -- วันเช็คเอาต์ และเวลาหมดการถือห้อง
        FROM Booking WHERE booking_id = ? AND customer_id = ? FOR UPDATE  -- ตามรหัสการจองและลูกค้า พร้อมล็อก
      `, [bookingId, customerId]);  // ค่าที่แทน ?
      const booking = bookingRows[0];  // แถวการจอง
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
      if (!eligibleBooking(booking)) throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Booking cannot add a tour");  // สถานะการจองไม่อนุญาตให้เพิ่มทัวร์ → 409
      const round = await lockRound(connection, input.tourRoundId);  // ล็อกรอบทัวร์ที่เลือก
      if (round.status !== "OPEN") throw new ApiError(409, "TOUR_ROUND_CLOSED", "Tour round is not open");  // รอบไม่ได้เปิด → 409
      if (round.tourDate < booking.checkIn || round.tourDate >= booking.checkOut) throw new ApiError(400, "TOUR_DATE_OUTSIDE_STAY", "Tour date must be inside the stay");  // วันทัวร์ต้องอยู่ในช่วงที่เข้าพัก ไม่งั้น 400
      const [[used]] = await connection.execute(`/* [REQ-09 / BR-48] */  -- นับที่นั่งที่ถูกจองแล้วในรอบนี้
        SELECT COUNT(*) AS count FROM TourReservation reservation  -- นับการจองทัวร์
        JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking
        WHERE reservation.tour_round_id = ? AND reservation.status <> 'CANCELLED'  -- ในรอบนี้และยังไม่ยกเลิก
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))  -- หรือการจองที่ยังมีผล
      `, [input.tourRoundId]);  // ส่งรหัสรอบเข้าไป
      if (Number(used.count) >= round.capacity) throw new ApiError(409, "TOUR_CAPACITY_FULL", "Tour round has no remaining seats");  // ที่นั่งเต็ม → 409
      const [[uses]] = await connection.execute(`/* [REQ-09 / BR-26] */  -- นับว่าผู้เข้าร่วมคนนี้จองทัวร์ไปแล้วกี่ครั้งในวันเดียวกัน
        SELECT COUNT(*) AS count FROM TourReservation reservation  -- นับการจองทัวร์
        JOIN TourRound other_round ON other_round.tour_round_id = reservation.tour_round_id  -- เชื่อมกับรอบทัวร์เพื่อดูวันที่
        JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking
        WHERE reservation.participant_code = ? AND other_round.tour_date = ?  -- ผู้เข้าร่วมคนเดียวกันในวันเดียวกัน
          AND reservation.status <> 'CANCELLED'  -- ไม่นับที่ยกเลิก
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))  -- หรือการจองที่ยังมีผล
      `, [input.participantCode, round.tourDate]);  // ส่งรหัสผู้เข้าร่วมและวันที่ทัวร์
      const sequence = Number(uses.count) + 1;  // ลำดับครั้งที่ของวันนี้ = ที่เคยจอง + 1
      const unitPriceCents = decimalToCents(round.baseRate) * sequence;  // ราคาแบบขั้นบันได: ราคาฐาน × ลำดับครั้ง (คิดเป็นสตางค์)
      const unitPrice = centsToDecimal(unitPriceCents);  // แปลงราคากลับเป็นทศนิยม
      const reservationStatus = booking.status === "PENDING_PAYMENT" ? "PENDING_PAYMENT" : "CONFIRMED";  // ถ้าการจองยังรอจ่าย การจองทัวร์ก็รอจ่าย ไม่งั้นยืนยันเลย
      const [result] = await connection.execute(`/* [REQ-09 / BR-26] */  -- เพิ่มการจองทัวร์
        INSERT INTO TourReservation  -- ลงตาราง TourReservation
          (booking_id, tour_round_id, participant_code, participant_name,  -- คอลัมน์ การจอง รอบ รหัสและชื่อผู้เข้าร่วม
           usage_sequence_for_day, unit_price_snapshot, status)  -- ลำดับครั้งในวัน ราคาที่ล็อกไว้ และสถานะ
        VALUES (?, ?, ?, ?, ?, ?, ?)  -- ค่าทั้ง 7 ช่อง
      `, [bookingId, input.tourRoundId, input.participantCode, input.participantName, sequence, unitPrice, reservationStatus]);  // ค่าที่แทน ?
      await addAmount(connection, bookingId, unitPriceCents);  // บวกราคาทัวร์เข้ายอดรวมของการจอง
      const response = { id: Number(result.insertId), bookingId, tourRoundId: input.tourRoundId,  // สร้างข้อมูลผลลัพธ์
        participantCode: input.participantCode, participantName: input.participantName,  // รหัสและชื่อผู้เข้าร่วม
        usageSequenceForDay: sequence, unitPrice, status: reservationStatus };  // ลำดับครั้ง ราคา และสถานะ
      await writeAudit(connection, { entityType: "TourReservation", entityId: response.id, action: "TOUR_PARTICIPANT_ADDED", actor: { type: "customer", id: customerId }, after: response });  // บันทึกประวัติการเพิ่มผู้เข้าร่วม
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method add

  async addParty(bookingId, customerId, input) {  // ลูกค้าจองทัวร์ฟรีแบบหลายคนพร้อมกันจากห้องที่จอง
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [bookingRows] = await connection.execute(`/* [REQ-09 / BR-50] */  -- อ่านการจองพร้อมห้องที่เลือก
        SELECT b.booking_id AS id, b.status,  -- รหัสการจองและสถานะ
               DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
               DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
               b.hold_expires_at AS holdExpiresAt, br.guest_count AS guestCount  -- เวลาหมดการถือห้อง และจำนวนแขกในห้อง
        FROM Booking b JOIN BookingRoom br ON br.booking_id = b.booking_id  -- จาก Booking เชื่อมกับ BookingRoom
        WHERE b.booking_id = ? AND b.customer_id = ? AND br.booking_room_id = ?  -- ของลูกค้าคนนี้และห้องที่ระบุ
        FOR UPDATE  -- ล็อกแถวไว้
      `, [bookingId, customerId, input.bookingRoomId]);  // ค่าที่แทน ?
      const booking = bookingRows[0];  // แถวการจอง
      if (!booking) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");  // ไม่พบห้องที่จอง → 404
      if (!eligibleBooking(booking)) throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Booking cannot add a tour");  // สถานะการจองไม่อนุญาต → 409
      if (input.quantity > Number(booking.guestCount)) {  // ถ้าจำนวนคนมากกว่าจำนวนแขกที่จองห้องไว้
        throw new ApiError(400, "TOUR_PARTY_TOO_LARGE", "Party exceeds the booked guest count");  // ตอบ 400 กลุ่มใหญ่เกินไป
      }  // จบเงื่อนไข
      const round = await lockRound(connection, input.tourRoundId);  // ล็อกรอบทัวร์
      if (round.status !== "OPEN") throw new ApiError(409, "TOUR_ROUND_CLOSED", "Tour round is not open");  // รอบไม่ได้เปิด → 409
      if (round.tourDate < booking.checkIn || round.tourDate >= booking.checkOut) {  // ถ้าวันทัวร์ไม่อยู่ในช่วงเข้าพัก
        throw new ApiError(400, "TOUR_DATE_OUTSIDE_STAY", "Tour date must be inside the stay");  // ตอบ 400
      }  // จบเงื่อนไข
      if (decimalToCents(round.baseRate) !== 0) {  // ถ้าทัวร์นี้มีราคา (ไม่ฟรี)
        throw new ApiError(409, "TOUR_PAYMENT_NOT_SUPPORTED", "Customer tours must be free");  // ไม่รองรับการจองแบบกลุ่มที่ต้องจ่ายเงิน → 409
      }  // จบเงื่อนไข
      const [[used]] = await connection.execute(`/* [REQ-09 / BR-48, BR-50] */  -- นับที่นั่งที่ถูกจองแล้วในรอบนี้
        SELECT COUNT(*) AS count FROM TourReservation reservation  -- นับการจองทัวร์
        JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking
        WHERE reservation.tour_round_id = ? AND reservation.status <> 'CANCELLED'  -- ในรอบนี้และยังไม่ยกเลิก
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
            OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))  -- หรือการจองที่ยังมีผล
      `, [input.tourRoundId]);  // ส่งรหัสรอบเข้าไป
      if (Number(used.count) + input.quantity > round.capacity) {  // ถ้าที่นั่งเหลือไม่พอสำหรับทั้งกลุ่ม
        throw new ApiError(409, "TOUR_CAPACITY_FULL", "Tour round has insufficient remaining seats");  // ตอบ 409 ที่นั่งไม่พอ
      }  // จบเงื่อนไข
      const status = booking.status === "PENDING_PAYMENT" ? "PENDING_PAYMENT" : "CONFIRMED";  // สถานะของการจองทัวร์ตามสถานะการจองห้อง
      const reservations = [];  // เก็บรายการที่สร้าง
      for (let index = 0; index < input.quantity; index += 1) {  // วนสร้างทีละคนตามจำนวน
        const participantCode = `WEB-${randomUUID()}`.toUpperCase();  // สร้างรหัสผู้เข้าร่วมแบบสุ่ม เช่น WEB-XXXX
        const [result] = await connection.execute(`/* [REQ-09 / BR-26, BR-49, BR-50] */  -- เพิ่มการจองทัวร์
          INSERT INTO TourReservation  -- ลงตาราง TourReservation
            (booking_id, tour_round_id, participant_code, participant_name,  -- คอลัมน์การจอง รอบ รหัสและชื่อ
             usage_sequence_for_day, unit_price_snapshot, status)  -- ลำดับครั้ง ราคา และสถานะ
          VALUES (?, ?, ?, NULL, 1, 0.00, ?)  -- ไม่มีชื่อ ลำดับ 1 ราคา 0.00
        `, [bookingId, input.tourRoundId, participantCode, status]);  // ค่าที่แทน ?
        const reservation = {  // ข้อมูลการจองที่สร้าง
          id: Number(result.insertId), participantCode, status, unitPrice: "0.00"  // รหัส รหัสผู้เข้าร่วม สถานะ ราคา 0
        };  // จบ object
        reservations.push(reservation);  // เก็บเข้ารายการ
        await writeAudit(connection, {  // บันทึกประวัติทีละคน
          entityType: "TourReservation", entityId: reservation.id,  // ประเภทข้อมูลและรหัส
          action: "TOUR_PARTICIPANT_ADDED", actor: { type: "customer", id: customerId },  // ชื่อการกระทำและผู้ทำ (ลูกค้า)
          after: { ...reservation, bookingId, tourRoundId: input.tourRoundId }  // ข้อมูลที่บันทึก
        });  // จบ writeAudit
      }  // จบวนลูป
      return {  // ส่งผลสรุปกลับ
        bookingId, tourRoundId: input.tourRoundId, bookingRoomId: input.bookingRoomId,  // การจอง รอบ และห้อง
        quantity: input.quantity, reservations, amount: "0.00", status  // จำนวนคน รายการ ยอดเงิน 0 และสถานะ
      };  // จบ object
    });  // จบ transaction
  }  // จบ method addParty

  async cancel(bookingId, reservationId, customerId) {  // ลูกค้ายกเลิกการจองทัวร์ 1 รายการ
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [rows] = await connection.execute(`/* [REQ-06 / BR-59, REQ-09 / BR-52] */  -- อ่านการจองทัวร์พร้อมสถานะการจองห้อง
        SELECT reservation.tour_reservation_id AS id, reservation.status,  -- รหัสและสถานะการจองทัวร์
               CAST(reservation.unit_price_snapshot AS CHAR) AS unitPrice,  -- ราคาที่ล็อกไว้
               b.status AS bookingStatus, b.hold_expires_at AS holdExpiresAt  -- สถานะการจองห้อง และเวลาหมดการถือ
        FROM TourReservation reservation JOIN Booking b ON b.booking_id = reservation.booking_id  -- จาก TourReservation เชื่อมกับ Booking
        WHERE reservation.tour_reservation_id = ? AND reservation.booking_id = ? AND b.customer_id = ? FOR UPDATE  -- ตามรหัส การจอง และลูกค้า พร้อมล็อก
      `, [reservationId, bookingId, customerId]);  // ค่าที่แทน ?
      const reservation = rows[0];  // แถวการจองทัวร์
      if (!reservation) throw new ApiError(404, "TOUR_RESERVATION_NOT_FOUND", "Tour reservation was not found");  // ไม่พบ → 404
      if (reservation.status === "CANCELLED") return { id: reservationId, bookingId, status: "CANCELLED", unitPrice: reservation.unitPrice };  // ถ้ายกเลิกไปแล้ว ส่งผลเดิมกลับ
      if (!eligibleBooking({ status: reservation.bookingStatus, holdExpiresAt: reservation.holdExpiresAt })) {  // ถ้าการจองห้องไม่อยู่ในสถานะที่ยกเลิกได้
        throw new ApiError(409, "TOUR_BOOKING_STATE_INVALID", "Tour can no longer be cancelled");  // ตอบ 409 ยกเลิกไม่ได้แล้ว
      }  // จบเงื่อนไข
      await connection.execute("/* [REQ-09 / BR-52] */ UPDATE TourReservation SET status = 'CANCELLED' WHERE tour_reservation_id = ?", [reservationId]);  // เปลี่ยนสถานะการจองทัวร์เป็น CANCELLED
      await addAmount(connection, bookingId, -decimalToCents(reservation.unitPrice));  // ลบราคาทัวร์ออกจากยอดรวมของการจอง
      const response = { id: reservationId, bookingId, status: "CANCELLED", unitPrice: reservation.unitPrice };  // ข้อมูลผลลัพธ์
      await writeAudit(connection, { entityType: "TourReservation", entityId: reservationId, action: "TOUR_PARTICIPANT_CANCELLED", actor: { type: "customer", id: customerId }, before: reservation, after: response });  // บันทึกประวัติการยกเลิก
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method cancel

  async #transaction(work) {  // ตัวช่วย transaction (private)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }  // เริ่ม → ทำงาน → commit → ส่งผลกลับ
    catch (error) { await connection.rollback(); if (error?.code === "ER_DUP_ENTRY") throw new ApiError(409, "TOUR_CONFLICT", "Tour record already exists"); throw error; }  // ถ้า error: rollback ถ้าข้อมูลซ้ำ → 409 ไม่งั้นส่ง error ต่อ
    finally { connection.release(); }  // คืน connection เสมอ
  }  // จบ #transaction
}  // จบคลาส ToursRepository

async function lockRound(connection, id) {  // อ่านรอบทัวร์ตามรหัสพร้อมล็อก
  const [rows] = await connection.execute(`/* [REQ-09 / BR-46, BR-47] */SELECT tr.tour_round_id AS id, tr.service_id AS serviceId,  -- รหัสรอบและรหัสทัวร์
    DATE_FORMAT(tr.tour_date, '%Y-%m-%d') AS tourDate, TIME_FORMAT(tr.start_time, '%H:%i:%s') AS startTime,  -- วันที่และเวลาเริ่ม
    tr.capacity, tr.status, CAST(s.default_rate AS CHAR) AS baseRate  -- ความจุ สถานะ และราคาฐาน
    FROM TourRound tr JOIN Service s ON s.service_id = tr.service_id WHERE tr.tour_round_id = ? FOR UPDATE`, [id]);  // เชื่อมกับ Service ตามรหัสรอบ และล็อกแถว
  if (!rows[0]) throw new ApiError(404, "TOUR_ROUND_NOT_FOUND", "Tour round was not found"); return rows[0];  // ไม่พบ → 404 ถ้าเจอส่งแถวกลับ
}  // จบ lockRound
function roundRecord(row) { return { ...row, id: Number(row.id), serviceId: Number(row.serviceId), capacity: Number(row.capacity), remainingSeats: row.remainingSeats == null ? undefined : Math.max(0, Number(row.remainingSeats)) }; }  // แปลงแถวรอบทัวร์ (ที่นั่งคงเหลือไม่ต่ำกว่า 0)
function eligibleBooking(booking) { return (booking.status === "PENDING_PAYMENT" && new Date(booking.holdExpiresAt).valueOf() > Date.now()) || ["PAYMENT_REVIEW","CONFIRMED","LATE_ARRIVAL","CHECKED_IN"].includes(booking.status); }  // การจองที่เพิ่มทัวร์ได้: รอจ่ายที่ยังไม่หมดเวลา หรือสถานะที่ยังมีผล
async function addAmount(connection, bookingId, cents) { const amount = centsToDecimal(Math.abs(cents)); const op = cents >= 0 ? "+" : "-"; await connection.execute(`/* [REQ-09 / BR-51] */UPDATE Booking SET service_subtotal_snapshot = service_subtotal_snapshot ${op} ?, total_snapshot = total_snapshot ${op} ? WHERE booking_id = ?`, [amount, amount, bookingId]); }  // ปรับยอดบริการและยอดรวมของการจอง (บวกหรือลบตามเครื่องหมายของ cents)

function dateRange(from, to) {  // สร้างรายการวันที่ตั้งแต่ from ถึง to
  const dates = [];  // เก็บผลลัพธ์
  const cursor = new Date(`${from}T00:00:00Z`);  // วันเริ่ม (เวลา UTC)
  const end = new Date(`${to}T00:00:00Z`);  // วันสุดท้าย
  while (cursor <= end) {  // วนจนกว่าจะเกินวันสุดท้าย
    dates.push(cursor.toISOString().slice(0, 10));  // เพิ่มวันที่รูปแบบ YYYY-MM-DD
    cursor.setUTCDate(cursor.getUTCDate() + 1);  // เลื่อนไปวันถัดไป
  }  // จบวนลูป
  return dates;  // ส่งรายการวันที่กลับ
}  // จบ dateRange

function normalizeTime(value) {  // ทำให้เวลาเป็นรูปแบบ HH:MM:SS
  const text = String(value);  // แปลงเป็นข้อความ
  return text.length === 5 ? `${text}:00` : text;  // ถ้าเป็น HH:MM ให้เติม :00
}  // จบ normalizeTime
