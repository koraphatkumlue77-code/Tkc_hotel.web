import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents } from "../bookings/money.js";  // นำเข้าตัวแปลงเงิน สตางค์ ↔ ทศนิยม

export class ServicesRepository {  // คลาสจัดการบริการเสริม (อาหารเช้า ฟิตเนส ซาวน่า ฯลฯ) ตาราง Service, BookingService, ServiceUsage
  constructor(pool) {  // รับ connection pool
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async list() {  // ดึงบริการเสริมที่ลูกค้าเลือกได้
    const [rows] = await this.pool.execute(`/* [REQ-08 / BR-17, BR-41] */  -- ยิง query
      SELECT service_id AS id, name, service_kind AS serviceKind, description,  -- รหัส ชื่อ ประเภท และรายละเอียด
             image_reference AS imageReference, schedule_json AS schedule,  -- รูป และตารางเวลา
             charge_unit AS chargeUnit, CAST(default_rate AS CHAR) AS defaultRate,  -- หน่วยคิดเงิน และราคาเริ่มต้น
             included_in_room AS includedInRoom  -- รวมอยู่ในค่าห้องหรือไม่
      FROM Service  -- จากตาราง Service
      WHERE active = TRUE AND visible = TRUE  -- เฉพาะที่เปิดใช้และแสดงผล
        AND service_kind NOT IN ('TOUR', 'ATTRACTION')  -- ไม่เอาทัวร์และสถานที่ท่องเที่ยว (มีโมดูลของตัวเอง)
      ORDER BY service_id  -- เรียงตามรหัส
    `);  // จบ query
    return rows.map((row) => ({ ...row, id: Number(row.id), includedInRoom: Boolean(row.includedInRoom) }));  // แปลงรหัสเป็น number และ includedInRoom เป็น true/false
  }  // จบ method list

  async listRounds(serviceId, bookingRoomId, date, customerId) {  // ดึงรอบเวลาของบริการ (ฟิตเนส/ซาวน่า) พร้อมที่ว่างของวันนั้น
    const [bookingRows] = await this.pool.execute(`/* [REQ-08 / BR-42] */  -- อ่านการจองของห้องที่ลูกค้าเลือก
      SELECT b.status, b.hold_expires_at AS holdExpiresAt,  -- สถานะ และเวลาหมดการถือห้อง
             DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut  -- วันเช็คเอาต์
      FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id  -- จาก BookingRoom เชื่อม Booking
      WHERE br.booking_room_id = ? AND b.customer_id = ?  -- ห้องนี้และเป็นของลูกค้าคนนี้
      LIMIT 1  -- เอาแค่ 1 แถว
    `, [bookingRoomId, customerId]);  // ค่าที่แทน ?
    const booking = bookingRows[0];  // แถวการจอง
    if (!booking) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");  // ไม่พบ → 404
    if (!eligibleCustomerService(booking)) {  // ถ้าสถานะการจองไม่อนุญาตให้เพิ่มบริการ
      throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Booking cannot add a service");  // ตอบ 409
    }  // จบเงื่อนไข
    if (date < booking.checkIn || date >= booking.checkOut) {  // ถ้าวันที่ขอไม่อยู่ในช่วงเข้าพัก
      throw new ApiError(400, "SERVICE_DATE_INVALID", "Service date must be inside the stay");  // ตอบ 400
    }  // จบเงื่อนไข
    const [serviceRows] = await this.pool.execute(`/* [REQ-08 / BR-42] */  -- อ่านบริการพร้อมตารางเวลา
      SELECT service_id AS id, schedule_json AS schedule  -- รหัส และตารางเวลา
      FROM Service  -- จากตาราง Service
      WHERE service_id = ? AND active = TRUE AND visible = TRUE  -- ตามรหัส ที่เปิดใช้และแสดงผล
        AND service_kind IN ('FITNESS', 'SAUNA')  -- เฉพาะฟิตเนสหรือซาวน่า
      LIMIT 1  -- เอาแค่ 1 แถว
    `, [serviceId]);  // ส่งรหัสบริการ
    const service = serviceRows[0];  // แถวบริการ
    if (!service) throw new ApiError(404, "SERVICE_NOT_FOUND", "Service was not found");  // ไม่พบ → 404
    const schedule = parseSchedule(service.schedule);  // แปลงตารางเวลา (ถ้าไม่มีจะ error 409)
    const [reservedRows] = await this.pool.execute(`/* [REQ-08 / BR-42] */  -- นับจำนวนคนที่จองแล้วในแต่ละรอบเวลาของวันนั้น
      SELECT TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่มรอบ
             SUM(su.quantity) AS reserved  -- รวมจำนวนคน
      FROM ServiceUsage su  -- จาก ServiceUsage
      JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id  -- เชื่อม BookingService
      JOIN Booking b ON b.booking_id = bs.booking_id  -- เชื่อม Booking
      WHERE bs.service_id = ? AND bs.status = 'SELECTED'  -- บริการนี้ที่ยังถูกเลือกอยู่
        AND su.usage_date = ? AND su.status = 'ACTIVE'  -- วันนั้นและยังใช้งานอยู่
        AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
          OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN'))  -- หรือสถานะที่ยังมีผล
      GROUP BY su.start_time  -- จัดกลุ่มตามเวลาเริ่ม
    `, [serviceId, date]);  // ส่งรหัสบริการและวันที่
    const reservedByTime = new Map(reservedRows.map((row) => [row.startTime, Number(row.reserved)]));  // ทำเป็น Map เวลา → จำนวนที่จองแล้ว
    return schedule.times.map((value) => {  // วนทุกรอบเวลาในตาราง
      const startTime = normalizeTime(value);  // ทำเวลาให้เป็นรูปแบบ HH:MM:SS
      const reserved = reservedByTime.get(startTime) || 0;  // จำนวนที่จองแล้วในรอบนี้ (ไม่มีให้เป็น 0)
      const capacity = Number.isSafeInteger(schedule.capacity) ? schedule.capacity : null;  // ความจุต่อรอบ (ถ้าไม่กำหนดให้เป็น null = ไม่จำกัด)
      return {  // ส่งข้อมูลรอบ
        startTime, capacity, reserved,  // เวลา ความจุ จำนวนที่จอง
        remaining: capacity == null ? null : Math.max(0, capacity - reserved)  // ที่ว่างคงเหลือ (ไม่จำกัด = null)
      };  // จบ object
    });  // จบการวนรอบ
  }  // จบ method listRounds

  async addCustomer(bookingId, customerId, input) {  // ลูกค้าเพิ่มบริการในการจองของตัวเอง
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockOwnedBooking(connection, bookingId, customerId);  // ล็อกการจองที่เป็นของลูกค้าคนนี้
      if (!eligibleCustomerService(booking)) {  // ถ้าสถานะการจองไม่อนุญาต
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Services can only be added during an active booking or stay");  // ตอบ 409
      }  // จบเงื่อนไข
      const result = await createService(connection, booking, input, null);  // สร้างรายการบริการ (ตรวจกฎและคิดราคาข้างใน)
      await addBookingAmount(connection, bookingId, result.amountCents);  // บวกค่าบริการเข้ายอดรวมการจอง
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "BookingService", entityId: result.data.id,  // ประเภทข้อมูลและรหัส
        action: "BOOKING_SERVICE_ADDED", actor: { type: "customer", id: customerId },  // ชื่อการกระทำ และผู้ทำ (ลูกค้า)
        after: result.data  // ข้อมูลที่เพิ่ม
      });  // จบ writeAudit
      return result.data;  // ส่งข้อมูลบริการกลับ
    });  // จบ transaction
  }  // จบ method addCustomer

  async cancelCustomer(bookingId, bookingServiceId, customerId) {  // ลูกค้ายกเลิกบริการที่เลือกไว้
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockOwnedBooking(connection, bookingId, customerId);  // ล็อกการจองของลูกค้า
      if (!["CONFIRMED", "LATE_ARRIVAL"].includes(booking.status)) {  // ยกเลิกได้เฉพาะการจองที่ยืนยันแล้วหรือแจ้งมาสาย
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Service can no longer be cancelled");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      const [rows] = await connection.execute(`/* [REQ-06 / BR-58] */  -- อ่านบริการที่จะยกเลิกพร้อมยอดเงิน
        SELECT bs.booking_service_id AS id, bs.status,  -- รหัสและสถานะ
               COALESCE(SUM(su.unit_price_snapshot * su.quantity), 0) AS amount  -- ยอดเงิน = ผลรวม ราคา × จำนวน
        FROM BookingService bs  -- จาก BookingService
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- LEFT JOIN รายการใช้งาน
        WHERE bs.booking_service_id = ? AND bs.booking_id = ?  -- ตามรหัสบริการและการจอง
        GROUP BY bs.booking_service_id, bs.status FOR UPDATE  -- จัดกลุ่มและล็อกแถว
      `, [bookingServiceId, bookingId]);  // ค่าที่แทน ?
      const service = rows[0];  // แถวบริการ
      if (!service) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "Booking service was not found");  // ไม่พบ → 404
      const amountCents = decimalToCents(String(service.amount));  // แปลงยอดเงินเป็นสตางค์
      if (service.status === "CANCELLED") {  // ถ้ายกเลิกไปแล้ว
        return { id: bookingServiceId, bookingId, status: "CANCELLED", amount: centsToDecimal(amountCents) };  // ส่งผลเดิมกลับ
      }  // จบเงื่อนไข
      if (service.status !== "SELECTED") {  // ถ้าสถานะไม่ใช่ SELECTED (เช่นใช้ไปแล้ว)
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Service can no longer be cancelled");  // ตอบ 409 ยกเลิกไม่ได้
      }  // จบเงื่อนไข
      await connection.execute("/* [REQ-06 / BR-58] */ UPDATE BookingService SET status = 'CANCELLED' WHERE booking_service_id = ?", [bookingServiceId]);  // เปลี่ยนสถานะบริการเป็น CANCELLED
      await connection.execute("/* [REQ-06 / BR-58] */ UPDATE ServiceUsage SET status = 'CANCELLED' WHERE booking_service_id = ?", [bookingServiceId]);  // เปลี่ยนรายการใช้งานทั้งหมดเป็น CANCELLED
      await addBookingAmount(connection, bookingId, -amountCents);  // ลบค่าบริการออกจากยอดรวมการจอง
      const response = { id: bookingServiceId, bookingId, status: "CANCELLED", amount: centsToDecimal(amountCents) };  // ข้อมูลผลลัพธ์
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "BookingService", entityId: bookingServiceId,  // ประเภทข้อมูลและรหัส
        action: "BOOKING_SERVICE_CANCELLED", actor: { type: "customer", id: customerId },  // ชื่อการกระทำ และผู้ทำ
        before: { status: service.status }, after: response  // สถานะก่อน และข้อมูลหลัง
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method cancelCustomer

  async addStaff(bookingId, employeeId, input) {  // พนักงานเพิ่มบริการแบบเสียเงินให้แขกที่เช็คอินแล้ว
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [replayRows] = await connection.execute(`/* [REQ-08 / BR-45] */  -- ตรวจว่า idempotency key นี้เคยใช้แล้วหรือยัง (ดูจาก AuditLog)
        SELECT after_data AS resultData  -- ข้อมูลผลลัพธ์ที่เคยบันทึก
        FROM AuditLog  -- จากตาราง AuditLog
        WHERE entity_type = 'BookingServiceRequest'  -- ประเภท BookingServiceRequest
          AND action = 'STAFF_SERVICE_ADDED'  -- การกระทำ STAFF_SERVICE_ADDED
          AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.idempotencyKey')) = ?  -- ที่ key ใน JSON ตรงกัน
        ORDER BY audit_log_id DESC LIMIT 1 FOR UPDATE  -- เอาล่าสุด 1 แถวและล็อก
      `, [input.idempotencyKey]);  // ส่ง key เข้าไป
      if (replayRows[0]) {  // ถ้าเคยทำแล้ว
        let stored;  // ตัวแปรเก็บข้อมูลเดิม
        try { stored = typeof replayRows[0].resultData === "string"  // แปลง JSON เป็น object
          ? JSON.parse(replayRows[0].resultData) : replayRows[0].resultData; } catch { stored = null; }  // ถ้าแปลงไม่ได้ให้เป็น null
        if (!stored || stored.bookingId !== bookingId  // ถ้าข้อมูลเดิมไม่มี หรือการจองไม่ตรง
            || stored.input?.serviceId !== input.serviceId  // หรือบริการไม่ตรง
            || stored.input?.bookingRoomId !== input.bookingRoomId  // หรือห้องไม่ตรง
            || stored.input?.quantity !== input.quantity  // หรือจำนวนไม่ตรง
            || stored.input?.usageDate !== input.usageDate  // หรือวันที่ไม่ตรง
            || stored.input?.startTime !== input.startTime  // หรือเวลาไม่ตรง
            || stored.input?.method !== input.method) {  // หรือช่องทางชำระไม่ตรง
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was used for different input");  // ตอบ 409 key ถูกใช้กับข้อมูลอื่น
        }  // จบเงื่อนไข
        return { data: stored.data, replayed: true };  // ข้อมูลตรงกัน → ส่งผลเดิม (ไม่ทำซ้ำ)
      }  // จบกรณีเคยทำ
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      if (booking.status !== "CHECKED_IN") {  // ต้องเป็นการจองที่เช็คอินแล้ว
        throw new ApiError(409, "BOOKING_SERVICE_STATE_INVALID", "Staff paid services require a checked-in booking");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      const result = await createService(connection, booking, input, employeeId);  // สร้างรายการบริการ (บันทึกพนักงานที่เพิ่ม)
      await addBookingAmount(connection, bookingId, result.amountCents);  // บวกค่าบริการเข้ายอดรวม
      const data = result.data;  // ข้อมูลบริการ
      await writeAudit(connection, {  // บันทึกประวัติ (ใช้เก็บ key กันทำซ้ำด้วย)
        entityType: "BookingServiceRequest", entityId: data.id,  // ประเภทและรหัส
        action: "STAFF_SERVICE_ADDED", actor: { type: "employee", id: employeeId },  // ชื่อการกระทำ และพนักงาน
        after: { idempotencyKey: input.idempotencyKey, bookingId, input, data }  // เก็บ key การจอง ข้อมูลที่ส่งมา และผลลัพธ์
      });  // จบ writeAudit
      return { data, replayed: false };  // ส่งผลกลับ (ไม่ใช่การทำซ้ำ)
    });  // จบ transaction
  }  // จบ method addStaff

  async #transaction(work) {  // ตัวช่วย transaction
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const result = await work(connection);  // รันงาน
      await connection.commit();  // ยืนยัน
      return result;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้าข้อมูลซ้ำ
        throw new ApiError(409, "SERVICE_CONFLICT", "Service request conflicts with an existing record");  // ตอบ 409
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ #transaction
}  // จบคลาส ServicesRepository

async function lockOwnedBooking(connection, bookingId, customerId) {  // ล็อกการจองที่ต้องเป็นของลูกค้าคนนี้
  const booking = await lockBooking(connection, bookingId, " AND customer_id = ?", [customerId]);  // เรียก lockBooking พร้อมเงื่อนไขลูกค้าเพิ่ม
  if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
  return booking;  // ส่งการจองกลับ
}  // จบ lockOwnedBooking

async function lockBooking(connection, bookingId, extra = "", values = []) {  // อ่านการจองพร้อมล็อก (extra = เงื่อนไขเพิ่มเติม)
  const [rows] = await connection.execute(`/* [REQ-08 / BR-45] */  -- ยิง query
    SELECT booking_id AS id, customer_id AS customerId, status, hold_expires_at AS holdExpiresAt,  -- รหัส ลูกค้า สถานะ และเวลาหมดการถือห้อง
           DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
           DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut  -- วันเช็คเอาต์
    FROM Booking WHERE booking_id = ?${extra} FOR UPDATE  -- ตามรหัส + เงื่อนไขเพิ่ม และล็อกแถว
  `, [bookingId, ...values]);  // ส่งรหัสและค่าเพิ่มเติม
  if (!rows[0] && !extra) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ถ้าไม่มีเงื่อนไขเพิ่มและไม่พบ → 404
  return rows[0] ? { ...rows[0], id: Number(rows[0].id), customerId: Number(rows[0].customerId) } : null;  // แปลงรหัสเป็น number หรือส่ง null
}  // จบ lockBooking

async function createService(connection, booking, input, employeeId) {  // สร้างรายการบริการ: ตรวจกฎทั้งหมดแล้วบันทึก
  const [roomRows] = await connection.execute(`/* [REQ-08 / BR-43, BR-44] */  -- อ่านห้องที่จอง
    SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId, br.guest_count AS guestCount,  -- รหัส ประเภทห้อง จำนวนแขก
           CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastRate  -- ราคาอาหารเช้าของประเภทห้อง
    FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id = br.room_type_id  -- จาก BookingRoom เชื่อม RoomType
    WHERE br.booking_room_id = ? AND br.booking_id = ? FOR UPDATE  -- ห้องนี้ในการจองนี้ และล็อก
  `, [input.bookingRoomId, booking.id]);  // ค่าที่แทน ?
  const bookingRoom = roomRows[0];  // แถวห้องที่จอง
  if (!bookingRoom) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");  // ไม่พบ → 404
  const [serviceRows] = await connection.execute(`/* [REQ-08 / BR-17, BR-41] */  -- อ่านบริการ
    SELECT service_id AS id, name, service_kind AS serviceKind, charge_unit AS chargeUnit,  -- รหัส ชื่อ ประเภท หน่วยคิดเงิน
           CAST(default_rate AS CHAR) AS defaultRate, included_in_room AS includedInRoom,  -- ราคา และรวมในห้องหรือไม่
           schedule_json AS schedule  -- ตารางเวลา
    FROM Service WHERE service_id = ? AND active = TRUE FOR UPDATE  -- ตามรหัสที่เปิดใช้ และล็อก
  `, [input.serviceId]);  // ส่งรหัสบริการ
  const service = serviceRows[0];  // แถวบริการ
  if (!service || ["TOUR", "ATTRACTION"].includes(service.serviceKind)) {  // ถ้าไม่พบ หรือเป็นทัวร์/สถานที่
    throw new ApiError(404, "SERVICE_NOT_FOUND", "Service was not found");  // ตอบ 404
  }  // จบเงื่อนไข
  if (employeeId == null) {  // ถ้าลูกค้าเป็นคนเพิ่ม (ไม่มีพนักงาน) ต้องตรวจเพิ่ม
    if (!input.usageDate || !input.startTime) {  // ต้องระบุวันและรอบ
      throw new ApiError(400, "SERVICE_ROUND_INVALID", "Service date and round are required");  // ไม่งั้นตอบ 400
    }  // จบเงื่อนไข
    const schedule = parseSchedule(service.schedule);  // แปลงตารางเวลา
    if (!schedule.times.map(normalizeTime).includes(input.startTime)) {  // รอบที่เลือกต้องมีในตาราง
      throw new ApiError(400, "SERVICE_ROUND_INVALID", "Service round is not available");  // ไม่งั้นตอบ 400
    }  // จบเงื่อนไข
    if (input.quantity > Number(bookingRoom.guestCount)) {  // จำนวนคนต้องไม่เกินจำนวนแขกในห้อง
      throw new ApiError(400, "SERVICE_PARTY_TOO_LARGE", "Party exceeds the booked guest count");  // ไม่งั้นตอบ 400
    }  // จบเงื่อนไข
    if (Number.isSafeInteger(schedule.capacity)) {  // ถ้ากำหนดความจุต่อรอบ
      const [[usage]] = await connection.execute(`/* [REQ-08 / BR-42] */  -- นับคนที่จองรอบนี้แล้ว
        SELECT COALESCE(SUM(su.quantity), 0) AS reserved  -- รวมจำนวนคน
        FROM ServiceUsage su  -- จาก ServiceUsage
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id  -- เชื่อม BookingService
        JOIN Booking b ON b.booking_id = bs.booking_id  -- เชื่อม Booking
        WHERE bs.service_id = ? AND bs.status = 'SELECTED'  -- บริการนี้ที่ยังเลือกอยู่
          AND su.usage_date = ? AND su.start_time = ? AND su.status = 'ACTIVE'  -- วันและรอบเดียวกัน ยังใช้งานอยู่
          AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
            OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN'))  -- หรือสถานะที่ยังมีผล
      `, [input.serviceId, input.usageDate, input.startTime]);  // ค่าที่แทน ?
      if (Number(usage.reserved) + input.quantity > schedule.capacity) {  // ถ้ารวมแล้วเกินความจุ
        throw new ApiError(409, "SERVICE_CAPACITY_FULL", "Service round has insufficient capacity");  // ตอบ 409 รอบเต็ม
      }  // จบเงื่อนไข
    }  // จบตรวจความจุ
  }  // จบการตรวจของลูกค้า
  if (["PER_ROOM_PER_STAY", "PER_ROOM_PER_DAY", "INCLUDED"].includes(service.chargeUnit)  // บริการที่คิดต่อห้อง หรือรวมในห้อง
      && input.quantity !== 1) {  // ต้องเลือกจำนวน 1 เท่านั้น
    throw new ApiError(400, "SERVICE_QUANTITY_INVALID", "This service is charged once per room selection");  // ไม่งั้นตอบ 400
  }  // จบเงื่อนไข
  if (service.serviceKind === "BREAKFAST") {  // ถ้าเป็นอาหารเช้า
    if (!input.usageDate || input.usageDate < booking.checkIn || input.usageDate >= booking.checkOut) {  // ต้องมีวันที่และอยู่ในช่วงเข้าพัก
      throw new ApiError(400, "SERVICE_DATE_INVALID", "Breakfast date must be inside the stay");  // ไม่งั้นตอบ 400
    }  // จบเงื่อนไข
  } else if (input.usageDate && (input.usageDate < booking.checkIn || input.usageDate >= booking.checkOut)) {  // บริการอื่นถ้าระบุวัน ต้องอยู่ในช่วงเข้าพัก
    throw new ApiError(400, "SERVICE_DATE_INVALID", "Service date must be inside the stay");  // ไม่งั้นตอบ 400
  }  // จบเงื่อนไข
  const [[duplicate]] = await connection.execute(`/* [REQ-08 / BR-44] */  -- ตรวจว่าเลือกบริการเดียวกันซ้ำหรือไม่
    SELECT COUNT(*) AS count  -- นับจำนวน
    FROM BookingService bs JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- จาก BookingService เชื่อม ServiceUsage
    WHERE bs.booking_id = ? AND bs.service_id = ? AND bs.status = 'SELECTED'  -- การจองเดียวกัน บริการเดียวกัน ที่ยังเลือกอยู่
      AND su.booking_room_id = ? AND su.status = 'ACTIVE'  -- ห้องเดียวกัน ยังใช้งาน
      AND (su.usage_date <=> ?) AND (su.start_time <=> ?)  -- วันและเวลาเดียวกัน (<=> เทียบได้แม้เป็น NULL)
  `, [booking.id, input.serviceId, input.bookingRoomId, input.usageDate, input.startTime]);  // ค่าที่แทน ?
  if (Number(duplicate.count) > 0) {  // ถ้าซ้ำ
    throw new ApiError(409, "BOOKING_SERVICE_DUPLICATE", "Service is already selected for this room and date");  // ตอบ 409
  }  // จบเงื่อนไข
  const unitPrice = service.serviceKind === "BREAKFAST" ? bookingRoom.breakfastRate : service.defaultRate;  // ราคาต่อหน่วย: อาหารเช้าใช้ราคาของประเภทห้อง บริการอื่นใช้ราคาบริการ
  if (["FITNESS", "SAUNA"].includes(service.serviceKind)) {  // ถ้าเป็นฟิตเนสหรือซาวน่า
    return createFacilityPassUsage(connection, booking, bookingRoom, service, input, employeeId, unitPrice);  // ใช้ระบบบัตรผ่าน (pass) แยกต่างหาก
  }  // จบเงื่อนไข
  const amountCents = multiply(decimalToCents(unitPrice), input.quantity);  // ยอดเงิน = ราคา × จำนวน (สตางค์)
  const [bookingService] = await connection.execute(`/* [REQ-08 / BR-17, BR-18] */  -- เพิ่มการเลือกบริการ
    INSERT INTO BookingService (booking_id, service_id, added_by, status)  -- ลงตาราง BookingService
    VALUES (?, ?, ?, 'SELECTED')  -- สถานะ SELECTED
  `, [booking.id, input.serviceId, employeeId]);  // ค่าที่แทน ? (พนักงานเป็น null ถ้าลูกค้าเพิ่ม)
  const [usage] = await connection.execute(`/* [REQ-08 / BR-18] */  -- เพิ่มรายการใช้งาน
    INSERT INTO ServiceUsage  -- ลงตาราง ServiceUsage
      (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)  -- คอลัมน์ที่บันทึก (ล็อกราคาไว้ ณ ตอนนี้)
    VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')  -- สถานะ ACTIVE
  `, [bookingService.insertId, input.bookingRoomId, input.usageDate, input.startTime, unitPrice, input.quantity]);  // ค่าที่แทน ?
  return {  // ส่งผลกลับ
    amountCents,  // ยอดเงินเป็นสตางค์
    data: {  // ข้อมูลบริการ
      id: Number(bookingService.insertId), usageId: Number(usage.insertId), bookingId: booking.id,  // รหัสบริการที่เลือก รหัสการใช้งาน การจอง
      serviceId: Number(service.id), serviceName: service.name, serviceKind: service.serviceKind,  // รหัส ชื่อ และประเภทบริการ
      bookingRoomId: input.bookingRoomId, usageDate: input.usageDate,  // ห้อง และวันที่ใช้
      startTime: input.startTime, quantity: input.quantity,  // เวลาเริ่ม และจำนวน
      unitPrice, amount: centsToDecimal(amountCents), status: "SELECTED"  // ราคา ยอดเงิน และสถานะ
    }  // จบ data
  };  // จบ object
}  // จบ createService

async function addBookingAmount(connection, bookingId, amountCents) {  // ปรับยอดบริการและยอดรวมของการจอง
  const amount = centsToDecimal(Math.abs(amountCents));  // ยอดเงินแบบไม่มีเครื่องหมาย
  const operator = amountCents >= 0 ? "+" : "-";  // บวกหรือลบตามเครื่องหมาย
  await connection.execute(`/* [REQ-04 / BR-33, REQ-08 / BR-40] */  -- อัปเดตการจอง
    UPDATE Booking  -- ตาราง Booking
    SET service_subtotal_snapshot = service_subtotal_snapshot ${operator} ?,  -- ยอดบริการ บวก/ลบ ยอดนี้
        total_snapshot = total_snapshot ${operator} ?  -- ยอดรวม บวก/ลบ ยอดนี้
    WHERE booking_id = ?  -- ตามรหัสการจอง
  `, [amount, amount, bookingId]);  // ค่าที่แทน ?
}  // จบ addBookingAmount

function multiply(cents, quantity) {  // คูณเงินแบบปลอดภัย (ใช้ BigInt)
  const value = BigInt(cents) * BigInt(quantity);  // ราคา × จำนวน
  if (value > 999999999999n) throw new ApiError(400, "SERVICE_AMOUNT_TOO_LARGE", "Service amount is too large");  // ถ้าเกินเพดาน ตอบ 400
  return Number(value);  // แปลงกลับเป็น number
}  // จบ multiply

function eligibleCustomerService(booking) {  // การจองที่ลูกค้าเพิ่มบริการได้
  return (booking.status === "PENDING_PAYMENT"  // รอจ่าย
      && new Date(booking.holdExpiresAt).valueOf() > Date.now())  // และยังไม่หมดเวลาถือห้อง
    || ["CONFIRMED", "LATE_ARRIVAL", "CHECKED_IN"].includes(booking.status);  // หรือยืนยันแล้ว แจ้งมาสาย หรือเช็คอินแล้ว
}  // จบ eligibleCustomerService

async function createFacilityPassUsage(connection, booking, bookingRoom, service, input, employeeId, unitPrice) {  // ระบบบัตรผ่านฟิตเนส/ซาวน่า: จ่ายครั้งเดียวต่อคน แล้วจองรอบได้เรื่อยๆ
  const [selected] = await connection.execute(`/* [REQ-08 / BR-42] */  -- หาการเลือกบริการนี้ของห้องนี้ที่มีอยู่แล้ว
    SELECT DISTINCT bs.booking_service_id AS id  -- รหัสแบบไม่ซ้ำ
    FROM BookingService bs  -- จาก BookingService
    JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- เชื่อม ServiceUsage
    WHERE bs.booking_id = ? AND bs.service_id = ? AND bs.status = 'SELECTED'  -- การจองนี้ บริการนี้ ที่ยังเลือกอยู่
      AND su.booking_room_id = ?  -- ห้องนี้
    ORDER BY bs.booking_service_id FOR UPDATE  -- เรียงและล็อก
  `, [booking.id, input.serviceId, input.bookingRoomId]);  // ค่าที่แทน ?
  let bookingServiceId = selected[0] ? Number(selected[0].id) : null;  // ถ้ามีอยู่แล้วใช้รหัสเดิม
  const ids = selected.map(({ id }) => Number(id));  // รายการรหัสทั้งหมด
  let passQuantity = 0;  // จำนวนบัตรผ่านที่จ่ายแล้ว
  if (ids.length > 0) {  // ถ้ามีการเลือกอยู่แล้ว
    const placeholders = ids.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวนรหัส
    const [[entitlement]] = await connection.execute(`/* [REQ-08 / BR-42] */  -- นับจำนวนบัตรผ่านที่จ่ายแล้ว
      SELECT COALESCE(SUM(CASE  -- รวมจำนวนแบบมีเงื่อนไข
        WHEN status = 'PASS_CHARGE' THEN quantity  -- แถว PASS_CHARGE นับเป็นบัตรผ่าน
        WHEN status = 'ACTIVE' AND unit_price_snapshot > 0 THEN quantity  -- แถวใช้งานที่มีราคา (ระบบเก่า) ก็นับ
        ELSE 0 END), 0) AS quantity  -- อย่างอื่นเป็น 0
      FROM ServiceUsage WHERE booking_service_id IN (${placeholders})  -- ของรหัสที่เลือกทั้งหมด
    `, ids);  // ส่งรายการรหัส
    passQuantity = Number(entitlement.quantity);  // จำนวนบัตรผ่านที่มี
  } else {  // ถ้ายังไม่เคยเลือก
    const [created] = await connection.execute(`/* [REQ-08 / BR-17, BR-42] */  -- สร้างการเลือกบริการใหม่
      INSERT INTO BookingService (booking_id, service_id, added_by, status)  -- ลงตาราง BookingService
      VALUES (?, ?, ?, 'SELECTED')  -- สถานะ SELECTED
    `, [booking.id, input.serviceId, employeeId]);  // ค่าที่แทน ?
    bookingServiceId = Number(created.insertId);  // เก็บรหัสที่สร้าง
  }  // จบ if/else
  const upgradeQuantity = Math.max(0, input.quantity - passQuantity);  // จำนวนบัตรผ่านที่ต้องซื้อเพิ่ม = จำนวนคนรอบนี้ − ที่มีแล้ว
  const amountCents = multiply(decimalToCents(unitPrice), upgradeQuantity);  // ยอดเงินที่ต้องจ่ายเพิ่ม
  if (upgradeQuantity > 0) {  // ถ้าต้องซื้อเพิ่ม
    await connection.execute(`/* [REQ-08 / BR-18, BR-42] */  -- บันทึกการซื้อบัตรผ่าน
      INSERT INTO ServiceUsage  -- ลงตาราง ServiceUsage
        (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)  -- คอลัมน์ที่บันทึก
      VALUES (?, ?, NULL, NULL, ?, ?, 'PASS_CHARGE')  -- ไม่มีวัน/เวลา สถานะ PASS_CHARGE
    `, [bookingServiceId, input.bookingRoomId, unitPrice, upgradeQuantity]);  // ค่าที่แทน ?
  }  // จบเงื่อนไข
  const [usage] = await connection.execute(`/* [REQ-08 / BR-18, BR-42] */  -- บันทึกการจองรอบ (ราคา 0 เพราะใช้บัตรผ่าน)
    INSERT INTO ServiceUsage  -- ลงตาราง ServiceUsage
      (booking_service_id, booking_room_id, usage_date, start_time, unit_price_snapshot, quantity, status)  -- คอลัมน์ที่บันทึก
    VALUES (?, ?, ?, ?, 0, ?, 'ACTIVE')  -- ราคา 0 สถานะ ACTIVE
  `, [bookingServiceId, input.bookingRoomId, input.usageDate, input.startTime, input.quantity]);  // ค่าที่แทน ?
  const finalPassQuantity = Math.max(passQuantity, input.quantity);  // จำนวนบัตรผ่านหลังทำรายการ
  return {  // ส่งผลกลับ
    amountCents,  // ยอดเงินที่ต้องจ่ายเพิ่ม (สตางค์)
    data: {  // ข้อมูลบริการ
      id: bookingServiceId, usageId: Number(usage.insertId), bookingId: booking.id,  // รหัสบริการ รหัสการใช้งาน การจอง
      serviceId: Number(service.id), serviceName: service.name, serviceKind: service.serviceKind,  // รหัส ชื่อ และประเภทบริการ
      bookingRoomId: input.bookingRoomId, usageDate: input.usageDate,  // ห้อง และวันที่
      startTime: input.startTime, quantity: input.quantity, passQuantity: finalPassQuantity,  // เวลา จำนวนคน และจำนวนบัตรผ่าน
      unitPrice, amount: centsToDecimal(amountCents), status: "SELECTED"  // ราคา ยอดเงิน และสถานะ
    }  // จบ data
  };  // จบ object
}  // จบ createFacilityPassUsage

function parseSchedule(value) {  // แปลงตารางเวลาจาก JSON
  const schedule = typeof value === "string" ? JSON.parse(value) : value;  // ถ้าเป็นข้อความให้ parse
  if (!schedule || !Array.isArray(schedule.times)) {  // ถ้าไม่มีตารางหรือไม่มีรายการเวลา
    throw new ApiError(409, "SERVICE_SCHEDULE_INVALID", "Service schedule is not configured");  // ตอบ 409 ยังไม่ได้ตั้งตารางเวลา
  }  // จบเงื่อนไข
  return schedule;  // ส่งตารางเวลากลับ
}  // จบ parseSchedule

function normalizeTime(value) {  // ทำเวลาให้เป็นรูปแบบ HH:MM:SS
  const text = String(value);  // แปลงเป็นข้อความ
  return text.length === 5 ? `${text}:00` : text;  // ถ้าเป็น HH:MM ให้เติม :00
}  // จบ normalizeTime
