import crypto from "node:crypto";  // นำเข้าโมดูล crypto ใช้สุ่มรหัสการจอง

import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents, percentageOfCents } from "./money.js";  // นำเข้าตัวแปลงเงิน และตัวคิดเปอร์เซ็นต์

const MAX_MONEY_CENTS = 999_999_999_999;  // เพดานยอดเงินสูงสุด (หน่วยสตางค์) กันตัวเลขล้น

export class BookingsRepository {  // คลาสจัดการการจองห้องพัก (ตาราง Booking, BookingRoom, BookingPromotion ฯลฯ)
  constructor(pool) {  // รับ connection pool
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async createCustomerBooking(input, customerId, options = {}) {  // สร้างการจองใหม่ (ลูกค้าจองออนไลน์ หรือ Walk-in ผ่าน options)
    let status = options.status ?? "PENDING_PAYMENT";  // สถานะเริ่มต้น: รอชำระเงิน (ถ้าไม่ได้กำหนดมา)
    const channel = options.channel ?? "ONLINE";  // ช่องทาง: ONLINE (ถ้าไม่ได้กำหนดมา)
    const actor = options.actor ?? { type: "customer", id: customerId };  // ผู้ทำรายการ: ลูกค้าคนนี้ (ถ้าไม่ได้กำหนดมา)
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction

      const requestedByType = countRequestedRooms(input.rooms);  // นับจำนวนห้องที่ขอแยกตามประเภท (Map ประเภท → จำนวน)
      const typeIds = [...requestedByType.keys()].sort((left, right) => left - right);  // รายการรหัสประเภทห้องเรียงจากน้อยไปมาก (ล็อกตามลำดับกัน deadlock)
      const roomTypes = await lockRoomTypes(connection, typeIds);  // ล็อกและอ่านข้อมูลประเภทห้อง (ราคา ความจุ)
      validateRoomSelections(input.rooms, roomTypes);  // ตรวจว่าจำนวนแขกไม่เกินความจุของประเภทห้อง
      await lockInventoryRooms(connection, typeIds);  // ล็อกห้องจริงทั้งหมดของประเภทเหล่านี้
      await ensureInventory(connection, input, requestedByType, roomTypes);  // ตรวจว่ามีห้องว่างพอในช่วงวันที่ขอ
      const promotions = await lockPromotions(connection, input.promotionCodes);  // ล็อกและอ่านโปรโมชันที่ลูกค้าใส่มา
      const calculated = calculateBooking(input, roomTypes, promotions);  // คำนวณราคา: ค่าห้อง ส่วนลด อาหารเช้า ยอดรวม และมัดจำ
      if (channel === "ONLINE" && calculated.totalCents === 0) status = "CONFIRMED";  // ถ้าจองออนไลน์แต่ยอดเป็น 0 ให้ยืนยันทันที (ไม่ต้องจ่าย)

      const resolvedCustomerId = options.walkInCustomer  // ถ้าเป็น Walk-in
        ? await resolveWalkInCustomer(connection, options.walkInCustomer, actor.id)  // หาหรือสร้างลูกค้าจากข้อมูลที่พนักงานกรอก
        : customerId;  // ไม่งั้นใช้รหัสลูกค้าที่ล็อกอินอยู่
      const bookingCode = createBookingCode();  // สร้างรหัสการจอง เช่น TKC-XXXX-XXXXXX

      const [bookingResult] = await connection.execute(`/* [REQ-02 / BR-9, BR-37, REQ-04 / BR-33, BR-34] */  -- บันทึกการจองหลัก
        INSERT INTO Booking  -- ลงตาราง Booking
          (booking_code, customer_id, status, status_changed_at, channel,  -- คอลัมน์ รหัสจอง ลูกค้า สถานะ เวลาเปลี่ยนสถานะ ช่องทาง
           check_in_date, check_out_date, hold_expires_at, deposit_rate,  -- วันเข้า วันออก เวลาหมดการถือห้อง อัตรามัดจำ
           room_subtotal_snapshot, service_subtotal_snapshot,  -- ยอดค่าห้อง ยอดบริการ
           discount_total_snapshot, total_snapshot)  -- ยอดส่วนลด ยอดรวม
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?,  -- ค่าที่จะบันทึก
                IF(? = 'PENDING_PAYMENT', DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE), NULL),  -- ถ้ารอชำระ ให้ถือห้องไว้ 15 นาที ไม่งั้นเป็น NULL
                ?, ?, ?, ?, ?)  -- อัตรามัดจำ และยอดต่างๆ
      `, [  // ค่าที่แทน ? ตามลำดับ
        bookingCode,  // รหัสการจอง
        resolvedCustomerId,  // รหัสลูกค้า
        status,  // สถานะ
        channel,  // ช่องทาง
        input.checkIn,  // วันเช็คอิน
        input.checkOut,  // วันเช็คเอาต์
        status,  // สถานะ (ใช้ใน IF เพื่อตั้งเวลาถือห้อง)
        calculated.depositRate,  // อัตรามัดจำ
        centsToDecimal(calculated.roomSubtotalCents),  // ยอดค่าห้อง
        centsToDecimal(calculated.serviceSubtotalCents),  // ยอดบริการ
        centsToDecimal(calculated.discountTotalCents),  // ยอดส่วนลด
        centsToDecimal(calculated.totalCents)  // ยอดรวม
      ]);  // จบ array ค่า

      const bookingId = Number(bookingResult.insertId);  // รหัสการจองที่เพิ่งสร้าง
      const bookingRooms = [];  // เก็บห้องที่บันทึก
      for (const room of input.rooms) {  // วนทุกห้องที่ขอ
        const roomType = roomTypes.get(room.roomTypeId);  // ข้อมูลประเภทห้อง
        const nightlyRateCents = decimalToCents(roomType.pricePerNight);  // ราคาต่อคืน (สตางค์)
        const netAmountCents = multiplyMoney(nightlyRateCents, input.nights);  // ราคารวม = ราคาต่อคืน × จำนวนคืน
        const [result] = await connection.execute(`/* [REQ-02 / BR-10, BR-27, BR-7] */  -- บันทึกห้องในการจอง
          INSERT INTO BookingRoom  -- ลงตาราง BookingRoom
            (booking_id, room_type_id, guest_count, nightly_rate_snapshot, net_amount)  -- คอลัมน์ การจอง ประเภท จำนวนแขก ราคาต่อคืน ราคารวม
          VALUES (?, ?, ?, ?, ?)  -- ค่าทั้ง 5 ช่อง
        `, [  // ค่าที่แทน ?
          bookingId,  // รหัสการจอง
          room.roomTypeId,  // ประเภทห้อง
          room.guestCount,  // จำนวนแขก
          centsToDecimal(nightlyRateCents),  // ราคาต่อคืน (ล็อกราคาไว้ ณ ตอนจอง)
          centsToDecimal(netAmountCents)  // ราคารวม
        ]);  // จบ query
        bookingRooms.push({  // เก็บข้อมูลห้อง
          id: Number(result.insertId),  // รหัสห้องในการจอง
          roomTypeId: room.roomTypeId,  // ประเภท
          guestCount: room.guestCount,  // จำนวนแขก
          nightlyRate: centsToDecimal(nightlyRateCents),  // ราคาต่อคืน
          netAmount: centsToDecimal(netAmountCents)  // ราคารวม
        });  // จบ push
      }  // จบวนลูป

      await assignPhysicalRooms(  // จัดห้องจริงให้ (เฉพาะ Walk-in ที่เลือกห้องมา)
        connection,  // connection ใน transaction
        bookingRooms,  // ห้องในการจอง
        options.roomAssignments ?? [],  // ห้องจริงที่เลือก (ไม่มีให้เป็น array ว่าง)
        input,  // ข้อมูลการจอง
        actor  // ผู้ทำ
      );  // จบการเรียก

      for (const promotion of calculated.promotions) {  // วนทุกโปรโมชันที่ใช้
        await connection.execute(`/* [REQ-04 / BR-53, BR-54, BR-55] */  -- บันทึกโปรโมชันในการจอง
          INSERT INTO BookingPromotion  -- ลงตาราง BookingPromotion
            (booking_id, promotion_id, sequence_no, percent_snapshot,  -- คอลัมน์ การจอง โปรโมชัน ลำดับ เปอร์เซ็นต์
             base_amount_before, discount_amount, base_amount_after)  -- ยอดก่อนลด ส่วนลด ยอดหลังลด
          VALUES (?, ?, ?, ?, ?, ?, ?)  -- ค่าทั้ง 7 ช่อง
        `, [  // ค่าที่แทน ?
          bookingId,  // รหัสการจอง
          promotion.id,  // รหัสโปรโมชัน
          promotion.sequence,  // ลำดับการใช้ (ลดต่อกันเป็นทอด)
          promotion.percent,  // เปอร์เซ็นต์
          promotion.baseBefore,  // ยอดก่อนลด
          promotion.discountAmount,  // ส่วนลด
          promotion.baseAfter  // ยอดหลังลด
        ]);  // จบ query
      }  // จบวนลูป

      if (input.breakfastDates.length > 0) {  // ถ้าเลือกอาหารเช้า
        const [serviceResult] = await connection.execute(`/* [REQ-08 / BR-43, BR-44] */  -- บันทึกการเลือกบริการอาหารเช้า
          INSERT INTO BookingService (booking_id, service_id, status)  -- ลงตาราง BookingService (service_id = 1 คืออาหารเช้า)
          VALUES (?, 1, 'SELECTED')  -- สถานะ SELECTED
        `, [bookingId]);  // ค่าที่แทน ?
        for (let index = 0; index < bookingRooms.length; index += 1) {  // วนทุกห้อง
          const room = bookingRooms[index];  // ห้องปัจจุบัน
          const roomType = roomTypes.get(room.roomTypeId);  // ประเภทห้อง (ใช้ราคาอาหารเช้า)
          for (const usageDate of input.breakfastDates) {  // วนทุกวันที่เลือกอาหารเช้า
            await connection.execute(`/* [REQ-08 / BR-18, BR-43] */  -- บันทึกการใช้บริการ
              INSERT INTO ServiceUsage  -- ลงตาราง ServiceUsage
                (booking_service_id, booking_room_id, usage_date,  -- คอลัมน์ บริการ ห้อง วันที่
                 unit_price_snapshot, quantity, status)  -- ราคา จำนวน สถานะ
              VALUES (?, ?, ?, ?, 1, 'ACTIVE')  -- จำนวน 1 สถานะ ACTIVE
            `, [  // ค่าที่แทน ?
              serviceResult.insertId,  // รหัสการเลือกบริการ
              room.id,  // รหัสห้องในการจอง
              usageDate,  // วันที่
              roomType.breakfastDailyRate  // ราคาอาหารเช้าของประเภทห้อง
            ]);  // จบ query
          }  // จบวนวันที่
        }  // จบวนห้อง
      }  // จบเงื่อนไขอาหารเช้า

      const [bookingRows] = await connection.execute(`/* [REQ-05 / BR-37] */  -- อ่านเวลาหมดการถือห้องและเวลาสร้าง
        SELECT hold_expires_at AS holdExpiresAt, created_at AS createdAt  -- เลือก 2 คอลัมน์
        FROM Booking WHERE booking_id = ?  -- ตามรหัสการจอง
      `, [bookingId]);  // ค่าที่แทน ?

      const response = {  // ข้อมูลผลลัพธ์
        id: bookingId,  // รหัส
        bookingCode,  // รหัสจอง
        status,  // สถานะ
        channel,  // ช่องทาง
        checkIn: input.checkIn,  // วันเข้า
        checkOut: input.checkOut,  // วันออก
        nights: input.nights,  // จำนวนคืน
        holdExpiresAt: bookingRows[0].holdExpiresAt,  // เวลาหมดการถือห้อง
        depositRate: calculated.depositRate,  // อัตรามัดจำ
        roomSubtotal: centsToDecimal(calculated.roomSubtotalCents),  // ยอดค่าห้อง
        serviceSubtotal: centsToDecimal(calculated.serviceSubtotalCents),  // ยอดบริการ
        discountTotal: centsToDecimal(calculated.discountTotalCents),  // ยอดส่วนลด
        total: centsToDecimal(calculated.totalCents),  // ยอดรวม
        paymentDue: centsToDecimal(calculated.paymentDueCents),  // ยอดที่ต้องจ่ายตอนนี้
        rooms: bookingRooms,  // รายการห้อง
        breakfastDates: input.breakfastDates,  // วันที่อาหารเช้า
        promotions: calculated.promotions,  // โปรโมชันที่ใช้
        createdAt: bookingRows[0].createdAt  // เวลาสร้าง
      };  // จบ object

      await writeAudit(connection, {  // บันทึกประวัติการสร้างการจอง
        entityType: "Booking",  // ประเภทข้อมูล
        entityId: bookingId,  // รหัสการจอง
        action: "BOOKING_CREATED",  // การกระทำ
        actor,  // ผู้ทำ
        after: response  // ข้อมูลการจอง
      });  // จบ writeAudit

      await connection.commit();  // ยืนยัน transaction
      return response;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิกทุกอย่าง
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method createCustomerBooking

  async createWalkIn(input, customerInput, employeeId) {  // พนักงานสร้างการจองแบบ Walk-in
    return this.createCustomerBooking(input, null, {  // ใช้ฟังก์ชันสร้างการจองตัวเดียวกัน
      status: "CONFIRMED",  // ยืนยันทันที
      channel: "WALK_IN",  // ช่องทาง Walk-in
      actor: { type: "employee", id: employeeId },  // ผู้ทำคือพนักงาน
      roomAssignments: customerInput.roomAssignments,  // ห้องจริงที่เลือก
      walkInCustomer: customerInput  // ข้อมูลลูกค้าที่กรอก
    });  // จบ options
  }  // จบ method createWalkIn

  async listStaff({ page, limit, channel, status }) {  // รายการการจองสำหรับพนักงาน (กรองช่องทาง/สถานะ แบ่งหน้า)

    const clauses = [];  // เงื่อนไข WHERE
    const values = [];  // ค่าที่แทน ?
    if (channel) {  // ถ้ากรองช่องทาง
      clauses.push("b.channel = ?");  // เพิ่มเงื่อนไขช่องทาง
      values.push(channel);  // ใส่ค่า
    }  // จบเงื่อนไข
    if (status) {  // ถ้ากรองสถานะ
      clauses.push("b.status = ?");  // เพิ่มเงื่อนไขสถานะ
      values.push(status);  // ใส่ค่า
    }  // จบเงื่อนไข
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";  // รวมเงื่อนไขเป็น WHERE

    const [[countRow]] = await this.pool.execute(  // นับจำนวนทั้งหมด
      `/* [REQ-03 / BR-8] */SELECT COUNT(*) AS total FROM Booking b ${where}`,  // SQL นับการจอง
      values  // ค่าที่แทน ?
    );  // จบ query

    const [rows] = await this.pool.execute(`/* [REQ-03 / BR-8] */  -- ดึงรายการการจอง
      SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,  -- รหัส รหัสจอง สถานะ
             b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- ช่องทาง วันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
             CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
             c.customer_id AS customerId, c.full_name AS customerName,  -- รหัสและชื่อลูกค้า
             b.created_at AS createdAt  -- เวลาสร้าง
      FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id  -- จาก Booking เชื่อม Customer
      ${where}  -- เงื่อนไขกรอง
      ORDER BY b.created_at DESC, b.booking_id DESC  -- เรียงล่าสุดก่อน
      LIMIT ? OFFSET ?  -- แบ่งหน้า
    `, [...values, limit, (page - 1) * limit]);  // ค่าที่แทน ?

    return { data: rows, meta: { page, limit, total: Number(countRow.total) } };  // ส่งผลกลับพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method listStaff

  async getStaff(bookingId) {  // รายละเอียดการจองแบบเต็มสำหรับพนักงาน

    const [rows] = await this.pool.execute(`/* [REQ-03 / BR-8, BR-25] */  -- อ่านการจองหลัก
      SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,  -- รหัส รหัสจอง สถานะ
             (b.status = 'PENDING_PAYMENT' AND NOT EXISTS (  -- พนักงานยกเลิกได้ถ้า รอชำระ และยังไม่มีการชำระเลย
               SELECT 1 FROM Payment p WHERE p.booking_id = b.booking_id  -- (ตรวจว่าไม่มีแถวใน Payment)
             )) AS canStaffCancelUnpaid,  -- ตั้งชื่อว่า canStaffCancelUnpaid
             b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- ช่องทาง วันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
             b.hold_expires_at AS holdExpiresAt,  -- เวลาหมดการถือห้อง
             CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
             CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,  -- ยอดบริการ
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
             CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
             c.customer_id AS customerId, c.full_name AS customerName,  -- รหัสและชื่อลูกค้า
             c.email AS customerEmail, c.phone AS customerPhone,  -- อีเมล เบอร์
             c.member_status AS customerMemberStatus  -- สถานะสมาชิก
      FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id  -- จาก Booking เชื่อม Customer
      WHERE b.booking_id = ? LIMIT 1  -- ตามรหัสการจอง
    `, [bookingId]);  // ค่าที่แทน ?
    const booking = rows[0];  // แถวการจอง
    if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404

    const [rooms, services, tours, payments, timeline] = await Promise.all([  // ดึงข้อมูลย่อย 5 ชุดพร้อมกัน

      this.pool.execute(`/* [REQ-07 / BR-14, BR-28] */  -- ชุด 1: ห้องในการจอง
        SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId,  -- รหัส และประเภท
               rt.type_name AS roomTypeName, br.guest_count AS guestCount,  -- ชื่อประเภท จำนวนแขก
               CAST(br.nightly_rate_snapshot AS CHAR) AS nightlyRate,  -- ราคาต่อคืน
               CAST(br.net_amount AS CHAR) AS netAmount,  -- ราคารวม
               ra.room_id AS assignedRoomId, r.room_code AS assignedRoomCode  -- ห้องจริงที่จัด และเลขห้อง
        FROM BookingRoom br  -- จาก BookingRoom
        JOIN RoomType rt ON rt.room_type_id = br.room_type_id  -- เชื่อม RoomType
        LEFT JOIN RoomAssignment ra ON ra.assignment_id = (  -- LEFT JOIN การจัดห้องล่าสุด
          SELECT MAX(current_ra.assignment_id)  -- รหัสการจัดล่าสุด
          FROM RoomAssignment current_ra  -- จาก RoomAssignment
          WHERE current_ra.booking_room_id = br.booking_room_id  -- ของห้องในการจองนี้
            AND current_ra.effective_to > current_ra.effective_from  -- ที่ยังมีผล
        )  -- (ปิดวงเล็บ)
        LEFT JOIN Room r ON r.room_id = ra.room_id  -- LEFT JOIN ห้องจริง
        WHERE br.booking_id = ? ORDER BY br.booking_room_id  -- ของการจองนี้ เรียงตามห้อง
      `, [bookingId]).then(([records]) => records),  // ค่าที่แทน ? แล้วเอาแค่แถว

      this.pool.execute(`/* [REQ-08 / BR-18] */  -- ชุด 2: บริการเสริม
        SELECT bs.booking_service_id AS id, s.name, bs.status,  -- รหัส ชื่อ สถานะ
               su.usage_date AS usageDate,  -- วันที่ใช้
               TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่ม
               su.quantity, CAST(CAST(CASE WHEN su.service_usage_id = (  -- จำนวน และยอดเงิน: ถ้าเป็นรายการใช้งานแรก
                 SELECT MIN(first_usage.service_usage_id) FROM ServiceUsage first_usage  -- (หารายการ ACTIVE แรก
                 WHERE first_usage.booking_service_id = bs.booking_service_id  -- ของบริการนี้
                   AND first_usage.status = 'ACTIVE'  -- ที่ยังใช้งาน)
               ) THEN (  -- ให้แสดงยอดรวม
                 SELECT COALESCE(SUM(charged.unit_price_snapshot * charged.quantity), 0)  -- รวม ราคา × จำนวน
                 FROM ServiceUsage charged  -- จาก ServiceUsage
                 WHERE charged.booking_service_id = bs.booking_service_id  -- ของบริการนี้
                   AND (charged.status = 'PASS_CHARGE'  -- ที่เป็นการซื้อบัตรผ่าน
                     OR (charged.status = 'ACTIVE' AND charged.unit_price_snapshot > 0))  -- หรือรายการใช้งานที่มีราคา
               ) ELSE 0 END AS DECIMAL(12,2)) AS CHAR) AS amount  -- ไม่งั้นเป็น 0 (กันนับยอดซ้ำ)
        FROM BookingService bs  -- จาก BookingService
        JOIN Service s ON s.service_id = bs.service_id  -- เชื่อม Service
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- LEFT JOIN รายการใช้งาน
        WHERE bs.booking_id = ? AND bs.status = 'SELECTED' AND su.status = 'ACTIVE'  -- ของการจองนี้ ที่ยังเลือกอยู่
        ORDER BY bs.booking_service_id, su.usage_date, su.start_time  -- เรียงตามบริการ วัน เวลา
      `, [bookingId]).then(([records]) => records),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-09 / BR-26] */  -- ชุด 3: ทัวร์
        SELECT s.name,  -- ชื่อทัวร์
               JSON_UNQUOTE(JSON_EXTRACT(s.schedule_json, '$.location')) AS location,  -- สถานที่ (จาก JSON ตารางเวลา)
               DATE_FORMAT(round_data.tour_date, '%Y-%m-%d') AS tourDate,  -- วันทัวร์
               TIME_FORMAT(round_data.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่ม
               COUNT(*) AS quantity, CAST(SUM(tr.unit_price_snapshot) AS CHAR) AS amount  -- จำนวนคน และยอดรวม
        FROM TourReservation tr  -- จาก TourReservation
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id  -- เชื่อม TourRound
        JOIN Service s ON s.service_id = round_data.service_id  -- เชื่อม Service
        WHERE tr.booking_id = ? AND tr.status <> 'CANCELLED'  -- ของการจองนี้ ไม่นับที่ยกเลิก
        GROUP BY tr.tour_round_id, s.name, location, round_data.tour_date, round_data.start_time  -- จัดกลุ่มตามรอบ
        ORDER BY round_data.tour_date, round_data.start_time, tr.tour_round_id  -- เรียงตามวัน เวลา
      `, [bookingId]).then(([records]) => records.map((record) => ({  // ค่าที่แทน ? แล้วแปลงแต่ละแถว
        ...record, quantity: Number(record.quantity)  // จำนวนเป็น number
      }))),  // จบการแปลง

      this.pool.execute(`/* [REQ-05 / BR-15, BR-16] */  -- ชุด 4: การชำระเงิน
        SELECT payment_id AS id, transaction_type AS transactionType,  -- รหัส และประเภท
               direction, method, CAST(amount AS CHAR) AS amount, status,  -- ทิศทาง ช่องทาง ยอด สถานะ
               submitted_at AS submittedAt, verified_at AS verifiedAt  -- เวลาส่ง และเวลาตรวจ
        FROM Payment  -- จากตาราง Payment
        WHERE booking_id = ?  -- ของการจองนี้
        ORDER BY COALESCE(submitted_at, requested_at, created_at), payment_id  -- เรียงตามเวลา
      `, [bookingId]).then(([records]) => records.map((record) => ({  // ค่าที่แทน ? แล้วแปลงแต่ละแถว
        ...record, id: Number(record.id)  // รหัสเป็น number
      }))),  // จบการแปลง

      this.pool.execute(`/* [REQ-12 / BR-23] */  -- ชุด 5: ไทม์ไลน์ประวัติการจอง
        SELECT log.action, log.reason,  -- การกระทำ และเหตุผล
               COALESCE(  -- สถานะหลังเปลี่ยน
                 JSON_UNQUOTE(JSON_EXTRACT(log.after_data, '$.status')),  -- จาก after_data.status
                 JSON_UNQUOTE(JSON_EXTRACT(log.after_data, '$.booking.status'))  -- หรือ after_data.booking.status
               ) AS status,  -- ตั้งชื่อว่า status
               log.actor_type AS actorType,  -- ชนิดผู้ทำ
               COALESCE(customer.full_name, employee.name,  -- ชื่อผู้ทำ: ลูกค้า หรือ พนักงาน
                 CASE log.actor_type WHEN 'CUSTOMER' THEN 'ลูกค้า'  -- ถ้าไม่มีชื่อ ใช้คำแทนตามชนิด
                      WHEN 'EMPLOYEE' THEN 'พนักงาน' ELSE 'ระบบ' END) AS actorName,  -- ระบบ
               DATE_FORMAT(log.created_at, '%Y-%m-%d %H:%i') AS createdAt  -- เวลาที่เกิด
        FROM AuditLog log  -- จากตาราง AuditLog
        LEFT JOIN Customer customer ON customer.customer_id = log.actor_customer_id  -- LEFT JOIN ลูกค้า
        LEFT JOIN Employee employee ON employee.employee_id = log.actor_employee_id  -- LEFT JOIN พนักงาน
        WHERE log.entity_type = 'Booking' AND log.entity_id = ?  -- เฉพาะประวัติของการจองนี้
        ORDER BY log.created_at, log.audit_log_id  -- เรียงตามเวลา
      `, [bookingId]).then(([records]) => records)  // ค่าที่แทน ?
    ]);  // จบ Promise.all

    const paidCents = payments.reduce((sum, payment) => {  // รวมยอดที่จ่ายแล้ว (สตางค์)
      if (!['VERIFIED', 'COMPLETED', 'APPROVED'].includes(payment.status)) return sum;  // นับเฉพาะที่ตรวจ/อนุมัติ/สำเร็จ
      const amount = decimalToCents(payment.amount);  // ยอดของรายการนี้
      return sum + (payment.direction === 'OUT' ? -amount : payment.direction === 'IN' ? amount : 0);  // เงินเข้าบวก เงินออกลบ
    }, 0);  // เริ่มจาก 0
    const totalCents = decimalToCents(booking.total);  // ยอดรวมการจอง (สตางค์)

    return {  // ส่งผลกลับ
      id: Number(booking.id),  // รหัส
      bookingCode: booking.bookingCode,  // รหัสจอง
      status: booking.status,  // สถานะ
      channel: booking.channel,  // ช่องทาง
      checkIn: booking.checkIn,  // วันเข้า
      checkOut: booking.checkOut,  // วันออก
      holdExpiresAt: booking.holdExpiresAt,  // เวลาหมดการถือห้อง
      roomSubtotal: booking.roomSubtotal,  // ยอดค่าห้อง
      serviceSubtotal: booking.serviceSubtotal,  // ยอดบริการ
      discountTotal: booking.discountTotal,  // ยอดส่วนลด
      total: booking.total,  // ยอดรวม
      payment: {  // ข้อมูลการชำระ
        paid: centsToDecimal(paidCents),  // จ่ายแล้ว
        outstanding: centsToDecimal(Math.max(0, totalCents - paidCents))  // ค้างชำระ (ไม่ต่ำกว่า 0)
      },  // จบ payment
      customer: {  // ข้อมูลลูกค้า
        id: Number(booking.customerId),  // รหัส
        fullName: booking.customerName,  // ชื่อ
        email: booking.customerEmail,  // อีเมล
        phone: booking.customerPhone,  // เบอร์
        memberStatus: booking.customerMemberStatus  // สถานะสมาชิก
      },  // จบ customer
      rooms,  // ห้อง
      services,  // บริการ
      tours,  // ทัวร์
      payments,  // การชำระ
      timeline  // ไทม์ไลน์
    };  // จบ object
  }  // จบ method getStaff

  async listMine(customerId, { page, limit }) {  // รายการการจองของลูกค้าที่ล็อกอิน
    const offset = (page - 1) * limit;  // จำนวนแถวที่ข้าม
    const [[countRow]] = await this.pool.execute(  // นับการจองของลูกค้า
      "/* [REQ-03 / BR-8] */ SELECT COUNT(*) AS total FROM Booking WHERE customer_id = ?",  // SQL นับ
      [customerId]  // ค่าที่แทน ?
    );  // จบ query
    const [rows] = await this.pool.execute(`/* [REQ-03 / BR-8, REQ-05 / BR-37] */  -- ดึงรายการ
      SELECT b.booking_id AS id, b.booking_code AS bookingCode,  -- รหัส รหัสจอง
             b.status, b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- สถานะ ช่องทาง วันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
             b.hold_expires_at AS holdExpiresAt,  -- เวลาหมดการถือห้อง
             CAST(b.deposit_rate AS CHAR) AS depositRate,  -- อัตรามัดจำ
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
             (SELECT GROUP_CONCAT(p.code ORDER BY bp.sequence_no SEPARATOR ', ')  -- รวมรหัสโปรโมชันเป็นข้อความเดียว
              FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id  -- จาก BookingPromotion เชื่อม Promotion
              WHERE bp.booking_id = b.booking_id) AS promotionCodes,  -- ของการจองนี้
             CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
             b.created_at AS createdAt, b.updated_at AS updatedAt,  -- เวลาสร้างและแก้ไข
             CASE  -- สถานะที่แสดงให้ลูกค้า
               WHEN b.status = 'PENDING_PAYMENT'  -- ถ้ารอชำระ
                    AND b.hold_expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'  -- และหมดเวลาถือห้อง 15 นาที → แสดงเป็น EXPIRED
               ELSE b.status  -- ไม่งั้นใช้สถานะจริง
             END AS effectiveStatus  -- ตั้งชื่อว่า effectiveStatus
      FROM Booking b  -- จากตาราง Booking
      WHERE b.customer_id = ?  -- ของลูกค้าคนนี้
      ORDER BY b.created_at DESC, b.booking_id DESC  -- เรียงล่าสุดก่อน
      LIMIT ? OFFSET ?  -- แบ่งหน้า
    `, [customerId, limit, offset]);  // ค่าที่แทน ?
    return { data: rows, meta: { page, limit, total: Number(countRow.total) } };  // ส่งผลกลับพร้อมข้อมูลการแบ่งหน้า
  }  // จบ method listMine

  async getMine(bookingId, customerId) {  // รายละเอียดการจองของลูกค้า
    const [bookingRows] = await this.pool.execute(`/* [REQ-03 / BR-8, REQ-05 / BR-37] */  -- อ่านการจองหลัก
      SELECT b.booking_id AS id, b.booking_code AS bookingCode,  -- รหัส รหัสจอง
             b.status, b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- สถานะ ช่องทาง วันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
             b.expected_arrival_at AS expectedArrivalAt,  -- เวลาที่แจ้งว่าจะมา
             b.hold_expires_at AS holdExpiresAt,  -- เวลาหมดการถือห้อง
             CAST(b.deposit_rate AS CHAR) AS depositRate,  -- อัตรามัดจำ
             CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
             CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,  -- ยอดบริการ
             CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
             CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
             b.created_at AS createdAt, b.updated_at AS updatedAt,  -- เวลาสร้างและแก้ไข
             CASE  -- สถานะที่แสดง
               WHEN b.status = 'PENDING_PAYMENT'  -- ถ้ารอชำระ
                    AND b.hold_expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'  -- และหมดเวลาแล้ว → EXPIRED
               ELSE b.status  -- ไม่งั้นใช้สถานะจริง
             END AS effectiveStatus  -- ตั้งชื่อว่า effectiveStatus
      FROM Booking b  -- จากตาราง Booking
      WHERE b.booking_id = ? AND b.customer_id = ?  -- ของการจองนี้และลูกค้านี้
      LIMIT 1  -- เอาแค่ 1 แถว
    `, [bookingId, customerId]);  // ค่าที่แทน ?
    const booking = bookingRows[0];  // แถวการจอง
    if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404

    const [rooms, tours, services, promotions, paymentRows, timeline, review, refunds] = await Promise.all([  // ดึงข้อมูลย่อย 8 ชุดพร้อมกัน

      this.pool.execute(`/* [REQ-02 / BR-10] */  -- ชุด 1: ห้องในการจอง
        SELECT br.booking_room_id AS id, br.room_type_id AS roomTypeId,  -- รหัส และประเภท
               rt.type_name AS roomTypeName, br.guest_count AS guestCount,  -- ชื่อประเภท และจำนวนแขก
               CAST(br.nightly_rate_snapshot AS CHAR) AS nightlyRate,  -- ราคาต่อคืน
               CAST(br.net_amount AS CHAR) AS netAmount  -- ราคารวม
        FROM BookingRoom br JOIN RoomType rt ON rt.room_type_id = br.room_type_id  -- จาก BookingRoom เชื่อม RoomType
        WHERE br.booking_id = ? ORDER BY br.booking_room_id  -- ของการจองนี้
      `, [bookingId]).then(([rows]) => rows),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-09 / BR-26] */  -- ชุด 2: ทัวร์ (รายคน)
        SELECT tr.tour_reservation_id AS id, tr.participant_name AS participantName,  -- รหัส และชื่อผู้เข้าร่วม
               tr.tour_round_id AS roundId, s.name,  -- รหัสรอบ และชื่อทัวร์
               JSON_UNQUOTE(JSON_EXTRACT(s.schedule_json, '$.location')) AS location,  -- สถานที่
               DATE_FORMAT(round_data.tour_date, '%Y-%m-%d') AS tourDate,  -- วันทัวร์
               TIME_FORMAT(round_data.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่ม
               tr.status, 1 AS quantity,  -- สถานะ และจำนวน 1
               CAST(tr.unit_price_snapshot AS CHAR) AS amount  -- ราคา
        FROM TourReservation tr  -- จาก TourReservation
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id  -- เชื่อม TourRound
        JOIN Service s ON s.service_id = round_data.service_id  -- เชื่อม Service
        WHERE tr.booking_id = ? AND tr.status <> 'CANCELLED'  -- ของการจองนี้ ไม่นับที่ยกเลิก
        ORDER BY round_data.tour_date, round_data.start_time, tr.tour_reservation_id  -- เรียงตามวัน เวลา
      `, [bookingId]).then(([rows]) => rows.map((row) => ({  // ค่าที่แทน ? แล้วแปลงแต่ละแถว
        ...row, id: Number(row.id), roundId: Number(row.roundId), quantity: Number(row.quantity)  // แปลงรหัส รอบ และจำนวนเป็น number
      }))),  // จบการแปลง

      this.pool.execute(`/* [REQ-08 / BR-18] */  -- ชุด 3: บริการเสริม
        SELECT bs.booking_service_id AS id, bs.service_id AS serviceId,  -- รหัส และรหัสบริการ
               s.name, s.service_kind AS serviceKind, bs.status,  -- ชื่อ ประเภท และสถานะ
               su.booking_room_id AS bookingRoomId, su.usage_date AS usageDate,  -- ห้อง และวันที่ใช้
               TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่ม
               CAST(CASE WHEN s.service_kind IN ('FITNESS', 'SAUNA')  -- ราคาต่อหน่วย: ฟิตเนส/ซาวน่าใช้ราคาบัตรผ่าน
                 THEN s.default_rate ELSE su.unit_price_snapshot END AS CHAR) AS unitPrice,  -- บริการอื่นใช้ราคาที่ล็อกไว้
               su.quantity,  -- จำนวน
               CAST(CAST(CASE WHEN su.service_usage_id = (  -- ยอดเงิน: ถ้าเป็นรายการใช้งานแรก
                 SELECT MIN(first_usage.service_usage_id) FROM ServiceUsage first_usage  -- (หารายการ ACTIVE แรก
                 WHERE first_usage.booking_service_id = bs.booking_service_id  -- ของบริการนี้
                   AND first_usage.status = 'ACTIVE'  -- ที่ยังใช้งาน)
               ) THEN (  -- ให้แสดงยอดรวม
                 SELECT COALESCE(SUM(charged.unit_price_snapshot * charged.quantity), 0)  -- รวม ราคา × จำนวน
                 FROM ServiceUsage charged  -- จาก ServiceUsage
                 WHERE charged.booking_service_id = bs.booking_service_id  -- ของบริการนี้
                   AND (charged.status = 'PASS_CHARGE'  -- ที่เป็นการซื้อบัตรผ่าน
                     OR (charged.status = 'ACTIVE' AND charged.unit_price_snapshot > 0))  -- หรือรายการที่มีราคา
               ) ELSE 0 END AS DECIMAL(12,2)) AS CHAR) AS amount  -- ไม่งั้นเป็น 0 (กันนับยอดซ้ำ)
        FROM BookingService bs  -- จาก BookingService
        JOIN Service s ON s.service_id = bs.service_id  -- เชื่อม Service
        LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- LEFT JOIN รายการใช้งาน
        WHERE bs.booking_id = ? AND su.status = 'ACTIVE'  -- ของการจองนี้ ที่ยังใช้งาน
        ORDER BY bs.booking_service_id, su.usage_date, su.booking_room_id  -- เรียงตามบริการ วันที่ ห้อง
      `, [bookingId]).then(([rows]) => rows),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-04 / BR-54, BR-55] */  -- ชุด 4: โปรโมชันที่ใช้
        SELECT bp.sequence_no AS sequence, p.code,  -- ลำดับ และโค้ด
               CAST(bp.percent_snapshot AS CHAR) AS percent,  -- เปอร์เซ็นต์
               CAST(bp.base_amount_before AS CHAR) AS baseBefore,  -- ยอดก่อนลด
               CAST(bp.discount_amount AS CHAR) AS discountAmount,  -- ส่วนลด
               CAST(bp.base_amount_after AS CHAR) AS baseAfter  -- ยอดหลังลด
        FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id  -- จาก BookingPromotion เชื่อม Promotion
        WHERE bp.booking_id = ? ORDER BY bp.sequence_no  -- ของการจองนี้ เรียงตามลำดับ
      `, [bookingId]).then(([rows]) => rows),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-05 / BR-16, BR-35] */  -- ชุด 5: ยอดที่จ่ายแล้ว
        SELECT COALESCE(SUM(CASE  -- รวมแบบมีเงื่อนไข
                 WHEN direction = 'IN' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN amount  -- เงินเข้าที่ยอมรับแล้ว บวก
                 WHEN direction = 'OUT' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN -amount  -- เงินออกที่ยอมรับแล้ว ลบ
                 ELSE 0 END), 0) AS paid  -- อย่างอื่นเป็น 0
        FROM Payment WHERE booking_id = ?  -- ของการจองนี้
      `, [bookingId]).then(([rows]) => rows),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-12 / BR-23] */  -- ชุด 6: ไทม์ไลน์
        SELECT action, reason, created_at AS createdAt  -- การกระทำ เหตุผล เวลา
        FROM AuditLog  -- จากตาราง AuditLog
        WHERE entity_type = 'Booking' AND entity_id = ?  -- เฉพาะของการจองนี้
        ORDER BY audit_log_id  -- เรียงตามลำดับ
      `, [bookingId]).then(([rows]) => rows),  // ค่าที่แทน ?

      this.pool.execute(`/* [REQ-11 / BR-70] */  -- ชุด 7: รีวิวของการจองนี้
        SELECT review_id AS id, rating, content, status, created_at AS createdAt  -- รหัส คะแนน ข้อความ สถานะ เวลา
        FROM Review WHERE booking_id = ? LIMIT 1  -- ของการจองนี้ 1 แถว
      `, [bookingId]).then(([rows]) => rows[0] ?? null),  // ค่าที่แทน ? ไม่มีให้เป็น null

      this.pool.execute(`/* [REQ-06 / BR-61] */  -- ชุด 8: คำขอคืนเงิน
        SELECT payment_id AS id, related_payment_id AS sourcePaymentId,  -- รหัส และรายการต้นทาง
               CAST(amount AS CHAR) AS amount, status, request_reason AS reason,  -- ยอด สถานะ เหตุผล
               requested_at AS requestedAt, approved_at AS approvedAt,  -- เวลาขอ และเวลาอนุมัติ
               rejection_reason AS rejectionReason, processed_at AS processedAt  -- เหตุผลที่ปฏิเสธ และเวลาจ่าย
        FROM Payment  -- จากตาราง Payment
        WHERE booking_id = ? AND transaction_type = 'REFUND_REQUEST'  -- ของการจองนี้ เฉพาะคำขอคืนเงิน
        ORDER BY requested_at DESC, payment_id DESC  -- เรียงล่าสุดก่อน
      `, [bookingId]).then(([rows]) => rows.map(row => ({  // ค่าที่แทน ? แล้วแปลงแต่ละแถว
        ...row,  // คัดลอกฟิลด์เดิม
        id: Number(row.id),  // รหัสเป็น number
        sourcePaymentId: Number(row.sourcePaymentId)  // รายการต้นทางเป็น number
      })))  // จบการแปลง
    ]);  // จบ Promise.all
    const paidCents = decimalToCents(String(paymentRows[0].paid));  // ยอดที่จ่ายแล้ว (สตางค์)
    const totalCents = decimalToCents(booking.total);  // ยอดรวม (สตางค์)
    return {  // ส่งผลกลับ
      ...booking,  // ข้อมูลการจองหลัก
      rooms,  // ห้อง
      services,  // บริการ
      tours,  // ทัวร์
      promotions,  // โปรโมชัน
      payment: {  // ข้อมูลการชำระ
        paid: centsToDecimal(paidCents),  // จ่ายแล้ว
        total: booking.total,  // ยอดรวม
        outstanding: centsToDecimal(Math.max(0, totalCents - paidCents))  // ค้างชำระ
      },  // จบ payment
      review,  // รีวิว
      refunds,  // คำขอคืนเงิน
      timeline  // ไทม์ไลน์
    };  // จบ object
  }  // จบ method getMine

  async cancelMine(bookingId, customerId, reason) {  // ลูกค้ายกเลิกการจองของตัวเอง
    return this.#customerTransition(bookingId, customerId, async (connection, before) => {  // ใช้ตัวช่วย transaction ของลูกค้า (ล็อกการจองให้แล้ว)

      if (before.status === "CANCELLED") return transitionResponse(before);  // ถ้ายกเลิกไปแล้ว ส่งผลเดิมกลับ

      if (!["PENDING_PAYMENT", "PAYMENT_REVIEW", "CONFIRMED", "LATE_ARRIVAL"].includes(before.status)) {  // ยกเลิกได้เฉพาะสถานะ รอจ่าย รอตรวจ ยืนยันแล้ว แจ้งมาสาย
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Booking can no longer be cancelled");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข

      if (before.checkIn <= bangkokDate(new Date())) {  // ต้องยกเลิกก่อนวันเช็คอิน
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Booking can only be cancelled before arrival day");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข

      const [pendingPayments] = before.status === "PAYMENT_REVIEW"  // ถ้ากำลังรอตรวจ ให้หาการชำระที่ค้างตรวจอยู่
        ? await connection.execute(`/* [REQ-06 / BR-56] */  -- ยิง query
            SELECT payment_id AS id FROM Payment  -- รหัสการชำระ
            WHERE booking_id = ? AND status = 'SUBMITTED'  -- ของการจองนี้ ที่ส่งแล้วรอตรวจ
              AND transaction_type IN ('PAYMENT', 'DEPOSIT', 'FULL_PAYMENT')  -- ประเภทค่าจอง
            ORDER BY payment_id FOR UPDATE  -- เรียงและล็อก
          `, [bookingId])  // ค่าที่แทน ?
        : [[]];  // ถ้าไม่ได้รอตรวจให้เป็นรายการว่าง

      await connection.execute(`/* [REQ-06 / BR-56] */  -- อัปเดตการจอง
        UPDATE Booking  -- ตาราง Booking
        SET status = 'CANCELLED', status_changed_at = CURRENT_TIMESTAMP  -- สถานะ CANCELLED และเวลาเปลี่ยน
        WHERE booking_id = ?  -- ตามรหัส
      `, [bookingId]);  // ค่าที่แทน ?
      const after = { ...transitionResponse(before), status: "CANCELLED" };  // ข้อมูลหลังยกเลิก
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking",  // ประเภทข้อมูล
        entityId: bookingId,  // รหัส
        action: "BOOKING_CANCELLED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำคือลูกค้า
        before: transitionResponse(before),  // ข้อมูลก่อน
        after: {  // ข้อมูลหลัง
          ...after,  // คัดลอกข้อมูลหลัง
          pendingPaymentIds: pendingPayments.map(payment => Number(payment.id))  // พร้อมรหัสการชำระที่ค้างตรวจ (ให้บัญชีตามต่อ)
        },  // จบ after
        reason  // เหตุผล
      });  // จบ writeAudit
      return after;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method cancelMine

  async cancelUnpaidAsStaff(bookingId, employeeId) {  // พนักงานยกเลิกการจองที่ยังไม่ได้จ่ายเงิน
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction

      const [bookingRows] = await connection.execute(`/* [REQ-06 / BR-56] */  -- อ่านการจอง
        SELECT booking_id AS id, booking_code AS bookingCode, status  -- รหัส รหัสจอง สถานะ
        FROM Booking WHERE booking_id = ? FOR UPDATE  -- ตามรหัส และล็อก
      `, [bookingId]);  // ค่าที่แทน ?
      const booking = bookingRows[0];  // แถวการจอง
      if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404

      if (booking.status !== "PENDING_PAYMENT") {  // ต้องเป็นสถานะรอชำระ
        throw new ApiError(409, "BOOKING_NOT_WAITING_FOR_PAYMENT", "Only unpaid bookings can be cancelled by staff");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข

      const [payments] = await connection.execute(  // ตรวจว่ามีประวัติการชำระหรือไม่
        "/* [REQ-06 / BR-56] */ SELECT payment_id FROM Payment WHERE booking_id = ? LIMIT 1 FOR UPDATE",  // SQL หาการชำระของการจองนี้ 1 แถว
        [bookingId]  // ค่าที่แทน ?
      );  // จบ query
      if (payments.length) {  // ถ้ามีประวัติการชำระ
        throw new ApiError(409, "BOOKING_HAS_PAYMENT", "This booking has payment history and cannot use unpaid cancellation");  // ตอบ 409 ใช้การยกเลิกแบบนี้ไม่ได้
      }  // จบเงื่อนไข
      await connection.execute(`/* [REQ-06 / BR-56] */  -- อัปเดตการจอง
        UPDATE Booking SET status = 'CANCELLED', status_changed_at = CURRENT_TIMESTAMP  -- สถานะ CANCELLED และเวลาเปลี่ยน
        WHERE booking_id = ?  -- ตามรหัส
      `, [bookingId]);  // ค่าที่แทน ?
      const after = { id: Number(booking.id), bookingCode: booking.bookingCode, status: "CANCELLED" };  // ข้อมูลหลังยกเลิก
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking", entityId: bookingId,  // ประเภทและรหัส
        action: "STAFF_BOOKING_CANCELLED_UNPAID",  // การกระทำ
        actor: { type: "employee", id: employeeId },  // ผู้ทำคือพนักงาน
        before: { bookingCode: booking.bookingCode, status: booking.status },  // ข้อมูลก่อน
        after,  // ข้อมูลหลัง
        reason: "พนักงานยกเลิกการจองก่อนลูกค้าส่งหลักฐานชำระเงิน"  // เหตุผล
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return after;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method cancelUnpaidAsStaff

  async declareLateArrival(bookingId, customerId, expectedArrivalAt) {  // ลูกค้าแจ้งว่าจะมาสาย
    return this.#customerTransition(bookingId, customerId, async (connection, before) => {  // ใช้ตัวช่วย transaction ของลูกค้า
      const requestedDate = bangkokDate(expectedArrivalAt);  // วันที่ที่จะมา (เวลาไทย)

      if (requestedDate < before.checkIn || requestedDate >= before.checkOut) {  // ถ้าวันที่ไม่อยู่ในช่วงเข้าพัก
        throw new ApiError(400, "ARRIVAL_OUTSIDE_STAY", "Expected arrival must be inside the booked stay");  // ตอบ 400
      }  // จบเงื่อนไข
      if (before.status === "LATE_ARRIVAL") return transitionResponse(before);  // ถ้าแจ้งไปแล้ว ส่งผลเดิมกลับ
      if (before.status !== "CONFIRMED") {  // ต้องเป็นการจองที่ยืนยันแล้ว
        throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Only a confirmed booking can declare late arrival");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      await connection.execute(`/* [REQ-07 / BR-63] */  -- อัปเดตการจอง
        UPDATE Booking  -- ตาราง Booking
        SET status = 'LATE_ARRIVAL', expected_arrival_at = ?,  -- สถานะ LATE_ARRIVAL และเวลาที่จะมา
            status_changed_at = CURRENT_TIMESTAMP  -- เวลาเปลี่ยนสถานะ
        WHERE booking_id = ?  -- ตามรหัส
      `, [expectedArrivalAt, bookingId]);  // ค่าที่แทน ?
      const after = {  // ข้อมูลหลังแก้
        ...transitionResponse(before),  // คัดลอกข้อมูลเดิม
        status: "LATE_ARRIVAL",  // สถานะใหม่
        expectedArrivalAt  // เวลาที่จะมา
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking",  // ประเภทข้อมูล
        entityId: bookingId,  // รหัส
        action: "LATE_ARRIVAL_DECLARED",  // การกระทำ
        actor: { type: "customer", id: customerId },  // ผู้ทำคือลูกค้า
        before: transitionResponse(before),  // ข้อมูลก่อน
        after  // ข้อมูลหลัง
      });  // จบ writeAudit
      return after;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method declareLateArrival

  async #customerTransition(bookingId, customerId, transition) {  // ตัวช่วย transaction สำหรับลูกค้า: ล็อกการจองแล้วส่งให้ฟังก์ชัน transition
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [rows] = await connection.execute(`/* [REQ-06 / BR-56, REQ-07 / BR-63] */  -- อ่านการจองของลูกค้า
        SELECT booking_id AS id, booking_code AS bookingCode, status,  -- รหัส รหัสจอง สถานะ
               DATE_FORMAT(check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
               DATE_FORMAT(check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
               expected_arrival_at AS expectedArrivalAt,  -- เวลาที่แจ้งว่าจะมา
               hold_expires_at AS holdExpiresAt  -- เวลาหมดการถือห้อง
        FROM Booking  -- จากตาราง Booking
        WHERE booking_id = ? AND customer_id = ?  -- ของการจองนี้และลูกค้านี้
        FOR UPDATE  -- ล็อกแถว
      `, [bookingId, customerId]);  // ค่าที่แทน ?
      const before = rows[0];  // ข้อมูลก่อนเปลี่ยน
      if (!before) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
      const result = await transition(connection, before);  // เรียกฟังก์ชันที่ส่งเข้ามา
      await connection.commit();  // ยืนยัน transaction
      return result;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ #customerTransition
}  // จบคลาส BookingsRepository

function transitionResponse(row) {  // แปลงแถวการจองเป็นข้อมูลผลลัพธ์แบบย่อ
  return {  // ส่ง object กลับ
    id: Number(row.id),  // รหัส
    bookingCode: row.bookingCode,  // รหัสจอง
    status: row.status,  // สถานะ
    checkIn: row.checkIn,  // วันเช็คอิน
    checkOut: row.checkOut,  // วันเช็คเอาต์
    expectedArrivalAt: row.expectedArrivalAt,  // เวลาที่แจ้งว่าจะมา
    holdExpiresAt: row.holdExpiresAt  // เวลาหมดการถือห้อง
  };  // จบ object
}  // จบ transitionResponse

function bangkokDate(value) {  // แปลงเวลาเป็นวันที่ตามเวลาไทย (YYYY-MM-DD)
  return new Intl.DateTimeFormat("en-CA", {  // สร้างตัวจัดรูปแบบ
    timeZone: "Asia/Bangkok",  // เวลาไทย
    year: "numeric",  // ปีเป็นตัวเลข
    month: "2-digit",  // เดือน 2 หลัก
    day: "2-digit"  // วัน 2 หลัก
  }).format(value);  // จัดรูปแบบค่าที่ส่งมา
}  // จบ bangkokDate

async function assignPhysicalRooms(connection, bookingRooms, roomAssignments, input, actor) {  // จัดห้องจริงตอนสร้าง Walk-in
  const requested = roomAssignments.filter((roomId) => roomId != null);  // เอาเฉพาะห้องที่เลือกมา (ไม่ใช่ null)
  if (requested.length === 0) return;  // ไม่ได้เลือกห้องเลย จบ

  if (actor.type !== "employee" || roomAssignments.length !== bookingRooms.length) {  // ต้องเป็นพนักงาน และจำนวนตรงกับห้องที่จอง
    throw new ApiError(400, "ROOM_ASSIGNMENT_INVALID", "Physical room assignments are invalid");  // ไม่งั้นตอบ 400
  }  // จบเงื่อนไข

  if (new Set(requested).size !== requested.length) {  // ห้องเดียวกันเลือกซ้ำไม่ได้
    throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "A physical room cannot be assigned twice");  // ตอบ 409
  }  // จบเงื่อนไข

  const lockIds = [...requested].sort((left, right) => left - right);  // เรียงรหัสห้องก่อนล็อก (กัน deadlock)
  const placeholders = lockIds.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวน
  const [roomRows] = await connection.execute(`/* [REQ-07 / BR-31] */  -- ล็อกห้องที่เลือก
    SELECT room_id AS id, room_type_id AS roomTypeId, current_status AS status  -- รหัส ประเภท สถานะ
    FROM Room WHERE room_id IN (${placeholders}) ORDER BY room_id FOR UPDATE  -- ตามรายการ เรียงและล็อก
  `, lockIds);  // ส่งรายการรหัส
  const physicalRooms = new Map(roomRows.map((room) => [Number(room.id), {  // ทำเป็น Map รหัสห้อง → ข้อมูลห้อง
    id: Number(room.id),  // รหัส
    roomTypeId: Number(room.roomTypeId),  // ประเภท
    status: room.status  // สถานะ
  }]));  // จบการสร้าง Map

  for (let index = 0; index < roomAssignments.length; index += 1) {  // วนทุกห้องในการจอง
    const roomId = roomAssignments[index];  // ห้องจริงที่เลือกให้ห้องนี้
    if (roomId == null) continue;  // ไม่ได้เลือก ข้าม
    const physicalRoom = physicalRooms.get(roomId);  // ข้อมูลห้องจริง
    const bookingRoom = bookingRooms[index];  // ห้องในการจอง

    if (!physicalRoom || physicalRoom.roomTypeId !== bookingRoom.roomTypeId) {  // ห้องต้องมีอยู่และประเภทตรงกัน
      throw new ApiError(400, "ROOM_ASSIGNMENT_INVALID", "Assigned room does not match the selected room type");  // ไม่งั้นตอบ 400
    }  // จบเงื่อนไข

    if (physicalRoom.status !== "AVAILABLE") {  // ห้องต้องว่าง
      throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room is not currently available");  // ไม่งั้นตอบ 409
    }  // จบเงื่อนไข

    const [[overlap]] = await connection.execute(`/* [REQ-01 / BR-12] */  -- ตรวจว่าห้องนี้ถูกจัดให้คนอื่นในช่วงเดียวกันหรือไม่
      SELECT COUNT(*) AS count  -- นับจำนวน
      FROM RoomAssignment ra  -- จาก RoomAssignment
      JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id  -- เชื่อม BookingRoom
      JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking
      WHERE ra.room_id = ?  -- ห้องนี้
        AND ra.effective_from < ?  -- เริ่มก่อนวันออกของเรา
        AND COALESCE(ra.effective_to, '9999-12-31 23:59:59') > ?  -- และสิ้นสุดหลังวันเข้าของเรา (ทับกัน)
        AND b.status IN ('CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')  -- การจองที่ยังมีผล
    `, [roomId, input.checkOut, input.checkIn]);  // ค่าที่แทน ?
    if (Number(overlap.count) > 0) {  // ถ้าทับกัน
      throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Assigned room is already occupied for this stay");  // ตอบ 409
    }  // จบเงื่อนไข
    await connection.execute(`/* [REQ-07 / BR-31, BR-28] */  -- บันทึกการจัดห้อง
      INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
        (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
      VALUES (?, ?, ?, ?, ?, 'Walk-in assignment')  -- เหตุผล Walk-in assignment
    `, [bookingRoom.id, roomId, actor.id, input.checkIn, input.checkOut]);  // ค่าที่แทน ?
  }  // จบวนลูป
}  // จบ assignPhysicalRooms

async function resolveWalkInCustomer(connection, { customerId, customer }, employeeId) {  // หาหรือสร้างลูกค้าสำหรับ Walk-in

  await connection.execute("/* [REQ-07 / BR-31] */ SELECT service_id FROM Service WHERE service_id = 1 FOR UPDATE");  // ล็อกแถวบริการที่ 1 เป็นตัวกลาง (กันสร้างลูกค้าซ้ำพร้อมกัน)
  if (customerId) {  // ถ้าพนักงานเลือกลูกค้าที่มีอยู่
    const [rows] = await connection.execute(  // อ่านลูกค้า
      "/* [REQ-03 / BR-24] */ SELECT customer_id AS id FROM Customer WHERE customer_id = ? AND active = TRUE FOR UPDATE",  // SQL หาลูกค้าที่ active และล็อก
      [customerId]  // ค่าที่แทน ?
    );  // จบ query
    if (!rows[0]) throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer was not found");  // ไม่พบ → 404
    return Number(rows[0].id);  // ส่งรหัสลูกค้ากลับ
  }  // จบกรณีเลือกลูกค้า

  const [existing] = await connection.execute(`/* [REQ-03 / BR-24, BR-25] */  -- หาลูกค้าจากประเภทและเลขเอกสาร
    SELECT customer_id AS id FROM Customer  -- รหัสลูกค้า
    WHERE identity_type = ? AND identity_number = ? AND active = TRUE  -- เอกสารตรงกัน และยัง active
    ORDER BY customer_id LIMIT 1 FOR UPDATE  -- เอา 1 แถว และล็อก
  `, [customer.identityType, customer.identityNumber]);  // ค่าที่แทน ?
  if (existing[0]) return Number(existing[0].id);  // เจอแล้วใช้คนเดิม

  try {  // เริ่มส่วนที่อาจเกิด error
    const [result] = await connection.execute(`/* [REQ-03 / BR-24, BR-25] */  -- สร้างลูกค้าใหม่
      INSERT INTO Customer  -- ลงตาราง Customer
        (full_name, email, phone, identity_type, identity_number,  -- คอลัมน์ ชื่อ อีเมล เบอร์ เอกสาร
         password_hash, member_status, registered_at, active)  -- รหัสผ่าน สถานะสมาชิก เวลาสมัคร สถานะ
      VALUES (?, ?, ?, ?, ?, NULL, 'WALK_IN', NULL, TRUE)  -- ไม่มีรหัสผ่าน สถานะ WALK_IN
    `, [  // ค่าที่แทน ?
      customer.fullName,  // ชื่อ
      customer.email,  // อีเมล
      customer.phone,  // เบอร์
      customer.identityType,  // ประเภทเอกสาร
      customer.identityNumber  // เลขเอกสาร
    ]);  // จบ query
    await writeAudit(connection, {  // บันทึกประวัติ
      entityType: "Customer",  // ประเภทข้อมูล
      entityId: result.insertId,  // รหัสลูกค้าใหม่
      action: "WALK_IN_CREATED",  // การกระทำ
      actor: { type: "employee", id: employeeId },  // ผู้ทำคือพนักงาน
      after: { ...customer, id: Number(result.insertId), memberStatus: "WALK_IN" }  // ข้อมูลลูกค้า
    });  // จบ writeAudit
    return Number(result.insertId);  // ส่งรหัสลูกค้าใหม่กลับ
  } catch (error) {  // ถ้าเกิด error

    if (error?.code === "ER_DUP_ENTRY") {  // ถ้าอีเมลซ้ำ
      throw new ApiError(409, "CUSTOMER_EMAIL_IN_USE", "Customer email is already in use");  // ตอบ 409
    }  // จบเงื่อนไข
    throw error;  // error อื่นส่งต่อ
  }  // จบ try/catch
}  // จบ resolveWalkInCustomer

async function lockPromotions(connection, codes) {  // ล็อกและอ่านโปรโมชันจากโค้ด
  if (codes.length === 0) return [];  // ไม่มีโค้ดส่งรายการว่าง
  const placeholders = codes.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวน
  const [rows] = await connection.execute(`/* [REQ-04 / BR-53] */  -- ยิง query
    SELECT promotion_id AS id, UPPER(code) AS code,  -- รหัส และโค้ด (ตัวใหญ่)
           CAST(discount_percent AS CHAR) AS percent, priority  -- เปอร์เซ็นต์ และลำดับความสำคัญ
    FROM Promotion  -- จากตาราง Promotion
    WHERE UPPER(code) IN (${placeholders})  -- โค้ดตรงกับที่ส่งมา (ไม่สนตัวเล็ก/ใหญ่)
      AND active = TRUE  -- เปิดใช้อยู่
      AND (valid_from IS NULL OR valid_from <= CURRENT_TIMESTAMP)  -- เริ่มใช้แล้ว
      AND (valid_until IS NULL OR valid_until > CURRENT_TIMESTAMP)  -- ยังไม่หมดอายุ
    ORDER BY priority, promotion_id  -- เรียงตามลำดับความสำคัญ
    FOR UPDATE  -- ล็อกแถว
  `, codes);  // ส่งรายการโค้ด
  if (rows.length !== codes.length) {  // ถ้าจำนวนที่เจอไม่เท่าที่ส่งมา (มีโค้ดใช้ไม่ได้)
    throw new ApiError(400, "PROMOTION_INVALID", "One or more promotion codes are invalid or unavailable");  // ตอบ 400
  }  // จบเงื่อนไข
  return rows.map((row) => ({  // แปลงแต่ละแถว
    id: Number(row.id),  // รหัส
    code: row.code,  // โค้ด
    percent: row.percent,  // เปอร์เซ็นต์
    priority: Number(row.priority)  // ลำดับ
  }));  // จบการแปลง
}  // จบ lockPromotions

function countRequestedRooms(rooms) {  // นับห้องที่ขอแยกตามประเภท
  const result = new Map();  // Map ประเภท → จำนวน
  for (const room of rooms) {  // วนทุกห้อง
    result.set(room.roomTypeId, (result.get(room.roomTypeId) ?? 0) + 1);  // เพิ่มจำนวนของประเภทนั้นทีละ 1
  }  // จบวนลูป
  return result;  // ส่ง Map กลับ
}  // จบ countRequestedRooms

async function lockRoomTypes(connection, typeIds) {  // ล็อกและอ่านประเภทห้อง
  const placeholders = typeIds.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวน
  const [rows] = await connection.execute(`/* [REQ-01 / BR-2, BR-7] */  -- ยิง query
    SELECT room_type_id AS id, capacity,  -- รหัส ความจุ
           CAST(price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน
           CAST(breakfast_daily_rate AS CHAR) AS breakfastDailyRate  -- ราคาอาหารเช้า
    FROM RoomType  -- จากตาราง RoomType
    WHERE room_type_id IN (${placeholders})  -- ตามรายการ
    ORDER BY room_type_id  -- เรียงตามรหัส
    FOR UPDATE  -- ล็อกแถว
  `, typeIds);  // ส่งรายการ
  return new Map(rows.map((row) => [Number(row.id), { ...row, id: Number(row.id), capacity: Number(row.capacity) }]));  // ทำเป็น Map รหัส → ข้อมูลประเภท
}  // จบ lockRoomTypes

async function lockInventoryRooms(connection, typeIds) {  // ล็อกห้องจริงทั้งหมดของประเภทที่ขอ (กันจองชนกัน)
  const placeholders = typeIds.map(() => "?").join(", ");  // สร้าง ?, ?, ... ตามจำนวน
  await connection.execute(`/* [REQ-02 / BR-27] */  -- ยิง query
    SELECT room_id  -- รหัสห้อง
    FROM Room  -- จากตาราง Room
    WHERE room_type_id IN (${placeholders})  -- ของประเภทเหล่านั้น
    ORDER BY room_id  -- เรียงตามรหัส
    FOR UPDATE  -- ล็อกแถว
  `, typeIds);  // ส่งรายการ
}  // จบ lockInventoryRooms

function validateRoomSelections(rooms, roomTypes) {  // ตรวจห้องที่เลือก
  for (const room of rooms) {  // วนทุกห้อง
    const roomType = roomTypes.get(room.roomTypeId);  // ข้อมูลประเภทห้อง
    if (!roomType) throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");  // ไม่พบประเภท → 404
    if (room.guestCount > roomType.capacity) {  // ถ้าจำนวนแขกเกินความจุ
      throw new ApiError(400, "ROOM_CAPACITY_EXCEEDED", "Guest count exceeds room capacity");  // ตอบ 400
    }  // จบเงื่อนไข
  }  // จบวนลูป
}  // จบ validateRoomSelections

async function ensureInventory(connection, input, requestedByType, roomTypes) {  // ตรวจว่ามีห้องว่างพอ
  for (const [roomTypeId, requested] of requestedByType) {  // วนทุกประเภทที่ขอ

    const [[inventory]] = await connection.execute(`/* [REQ-01 / BR-6, BR-12, BR-5] */  -- นับห้องในประเภทนี้
      SELECT  -- เลือก 3 ค่า
        (SELECT COUNT(*) FROM Room WHERE room_type_id = ?) AS totalRooms,  -- [A] จำนวนห้องจริงทั้งหมดในประเภทนี้
        (SELECT COUNT(*)  -- [B] จำนวนห้องที่ถูกจองในช่วงวันซ้อนกัน
         FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id  -- จาก BookingRoom เชื่อม Booking
         WHERE br.room_type_id = ?  -- ประเภทนี้
           AND b.check_in_date < ? AND b.check_out_date > ?  -- ช่วงวันที่ทับกัน
           AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- รอจ่ายที่ยังไม่หมดเวลา
                OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL'))) AS reservedRooms,  -- หรือสถานะที่ยังมีผล
        (SELECT COUNT(DISTINCT blocked.room_id)  -- [C] จำนวนห้องที่ใช้ไม่ได้ (ไม่นับซ้ำ)
         FROM (  -- จากผลรวมของ 2 ชุด
           SELECT close_event.room_id  -- C1: ห้องที่ถูกปิด
           FROM RoomEvent close_event  -- จาก RoomEvent
           WHERE close_event.event_type = 'ROOM_CLOSED'  -- เฉพาะ ROOM_CLOSED
             AND COALESCE(close_event.effective_from, close_event.created_at) < ?  -- เริ่มปิดก่อนวันออก
             AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > ?  -- ยังไม่หมดช่วงปิดก่อนวันเข้า
             AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
               SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
               WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
                 AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
                 AND COALESCE(reopen.effective_from, reopen.created_at) <= ?  -- ที่มีผลก่อนหรือตรงวันเข้า
             )  -- (ปิดวงเล็บ)
           UNION  -- รวมกับ
           SELECT queued.room_id  -- C2: ห้องที่รอทำความสะอาด
           FROM RoomEvent queued  -- จาก RoomEvent
           WHERE queued.event_type = 'CLEANING_QUEUED'  -- เฉพาะ CLEANING_QUEUED
             AND NOT EXISTS (  -- ที่ยังไม่มี
               SELECT 1 FROM RoomEvent done  -- เหตุการณ์ทำความสะอาด
               WHERE done.related_event_id = queued.room_event_id  -- ที่อ้างอิงคิวนี้
                 AND done.event_type = 'CLEANING_COMPLETED'  -- และเสร็จแล้ว
             )  -- (ปิดวงเล็บ)
         ) blocked  -- ตั้งชื่อชุดรวมว่า blocked
         JOIN Room blocked_room ON blocked_room.room_id = blocked.room_id  -- เชื่อม Room เพื่อดูประเภท
         WHERE blocked_room.room_type_id = ?) AS blockedRooms  -- เฉพาะประเภทนี้
    `, [  // ค่าที่แทน ? ตามลำดับ
      roomTypeId,  // [A] ประเภท
      roomTypeId,  // [B] ประเภท
      input.checkOut,  // [B] วันออก
      input.checkIn,  // [B] วันเข้า
      input.checkOut,  // [C1] วันออก
      input.checkIn,  // [C1] วันเข้า
      input.checkIn,  // [C1] วันเข้า
      roomTypeId  // [C] ประเภท
    ]);  // จบ query

    const available = Number(inventory.totalRooms)  // ห้องว่าง = ทั้งหมด
      - Number(inventory.reservedRooms)  // − ที่ถูกจอง
      - Number(inventory.blockedRooms);  // − ที่ใช้ไม่ได้
    if (available < requested) {  // ถ้าว่างไม่พอ
      throw new ApiError(409, "ROOM_INVENTORY_UNAVAILABLE", "Requested room inventory is no longer available", {  // ตอบ 409 ห้องไม่พอ
        roomTypeId,  // ประเภทห้อง
        available: Math.max(0, available),  // จำนวนที่ว่าง
        requested  // จำนวนที่ขอ
      });  // จบ ApiError
    }  // จบเงื่อนไข
    if (!roomTypes.has(roomTypeId)) {  // ถ้าไม่มีประเภทนี้
      throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");  // ตอบ 404
    }  // จบเงื่อนไข
  }  // จบวนลูป
}  // จบ ensureInventory

function calculateBooking(input, roomTypes, promotionRecords) {  // คำนวณราคาการจอง

  let roomSubtotalCents = 0;  // ยอดค่าห้องรวม (สตางค์)
  let serviceSubtotalCents = 0;  // ยอดบริการรวม (สตางค์)
  for (const room of input.rooms) {  // วนทุกห้อง
    const roomType = roomTypes.get(room.roomTypeId);  // ข้อมูลประเภทห้อง

    roomSubtotalCents = addMoney(  // ค่าห้อง +=
      roomSubtotalCents,  // ยอดเดิม
      multiplyMoney(decimalToCents(roomType.pricePerNight), input.nights)  // ราคาต่อคืน × จำนวนคืน
    );  // จบ addMoney

    serviceSubtotalCents = addMoney(  // ค่าอาหารเช้า +=
      serviceSubtotalCents,  // ยอดเดิม
      multiplyMoney(decimalToCents(roomType.breakfastDailyRate), input.breakfastDates.length)  // ราคาอาหารเช้า × จำนวนวัน
    );  // จบ addMoney
  }  // จบวนลูป

  let discountedRoomCents = roomSubtotalCents;  // ยอดค่าห้องหลังลด เริ่มจากยอดเต็ม
  const promotions = promotionRecords.map((promotion, index) => {  // คิดโปรโมชันทีละตัวแบบลดต่อเนื่อง
    const baseBeforeCents = discountedRoomCents;  // ยอดก่อนลดรอบนี้
    const discountCents = Math.min(  // ส่วนลด = ค่าที่น้อยกว่าระหว่าง
      baseBeforeCents,  // ยอดก่อนลด
      percentageOfCents(baseBeforeCents, promotion.percent)  // และ ยอดก่อนลด × เปอร์เซ็นต์
    );  // จบ Math.min
    discountedRoomCents -= discountCents;  // หักส่วนลดออก
    return {  // ส่งข้อมูลโปรโมชัน
      id: promotion.id,  // รหัส
      code: promotion.code,  // โค้ด
      sequence: index + 1,  // ลำดับ
      percent: promotion.percent,  // เปอร์เซ็นต์
      baseBefore: centsToDecimal(baseBeforeCents),  // ยอดก่อนลด
      discountAmount: centsToDecimal(discountCents),  // ส่วนลด
      baseAfter: centsToDecimal(discountedRoomCents)  // ยอดหลังลด
    };  // จบ object
  });  // จบ map

  const discountTotalCents = roomSubtotalCents - discountedRoomCents;  // ส่วนลดรวม = ยอดเต็ม − ยอดหลังลด
  const totalCents = addMoney(discountedRoomCents, serviceSubtotalCents);  // ยอดรวม = ค่าห้องหลังลด + ค่าบริการ

  const depositRate = input.paymentChoice === "full"  // อัตรามัดจำ: จ่ายเต็ม
    ? "100.00"  // = 100%
    : input.rooms.length > 1 ? "40.00" : "20.00";  // ไม่งั้น หลายห้อง 40% / ห้องเดียว 20%

  return {  // ส่งผลกลับ
    roomSubtotalCents,  // ยอดค่าห้อง
    serviceSubtotalCents,  // ยอดบริการ
    discountTotalCents,  // ส่วนลดรวม
    totalCents,  // ยอดรวม
    depositRate,  // อัตรามัดจำ
    paymentDueCents: totalCents === 0  // ยอดที่ต้องจ่ายตอนนี้: ยอดเป็น 0
      ? 0  // ไม่ต้องจ่าย
      : Math.max(1, percentageOfCents(totalCents, depositRate)),  // ไม่งั้น ยอดรวม × มัดจำ (อย่างน้อย 1 สตางค์)
    promotions  // รายการโปรโมชัน
  };  // จบ object
}  // จบ calculateBooking

function multiplyMoney(cents, quantity) {  // คูณเงินแบบปลอดภัยด้วย BigInt
  const result = BigInt(cents) * BigInt(quantity);  // คูณ
  if (result > BigInt(MAX_MONEY_CENTS)) amountTooLarge();  // ถ้าเกินเพดาน error
  return Number(result);  // แปลงกลับเป็น number
}  // จบ multiplyMoney

function addMoney(left, right) {  // บวกเงินแบบปลอดภัยด้วย BigInt
  const result = BigInt(left) + BigInt(right);  // บวก
  if (result > BigInt(MAX_MONEY_CENTS)) amountTooLarge();  // ถ้าเกินเพดาน error
  return Number(result);  // แปลงกลับเป็น number
}  // จบ addMoney

function amountTooLarge() {  // โยน error ยอดเงินเกินเพดาน
  throw new ApiError(400, "BOOKING_AMOUNT_TOO_LARGE", "Booking amount exceeds the supported limit");  // ตอบ 400
}  // จบ amountTooLarge

function createBookingCode() {  // สร้างรหัสการจอง
  const time = Date.now().toString(36).toUpperCase();  // เวลาปัจจุบันแปลงเป็นฐาน 36 ตัวใหญ่
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();  // สุ่ม 3 ไบต์เป็นเลขฐาน 16
  return `TKC-${time}-${random}`;  // รวมเป็น TKC-เวลา-สุ่ม
}  // จบ createBookingCode
