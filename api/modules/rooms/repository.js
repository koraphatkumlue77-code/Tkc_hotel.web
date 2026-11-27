import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { isRoomTransitionAllowed } from "./policy.js";  // นำเข้ากฎว่าตำแหน่งไหนเปลี่ยนสถานะห้องจากอะไรเป็นอะไรได้

export class RoomsRepository {  // คลาสจัดการห้องพักและประเภทห้อง (ตาราง Room, RoomType)
  constructor(pool) {  // รับ connection pool
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async listRoomTypes() {  // ดึงประเภทห้องทั้งหมดพร้อมจำนวนห้อง
    const [rows] = await this.pool.query(`/* BR-2 หน้าแสดงประเภทห้อง (REQ-01) */  -- ยิง query (ไม่มีพารามิเตอร์)
      SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,  -- รหัส ชื่อ และจำนวนคนที่พักได้
             CAST(rt.price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน (แปลงเป็นข้อความกันทศนิยมเพี้ยน)
             CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,  -- ราคาอาหารเช้าต่อวัน
             COUNT(r.room_id) AS totalRooms  -- นับจำนวนห้องของประเภทนี้
      FROM RoomType rt  -- จากตาราง RoomType
      LEFT JOIN Room r ON r.room_type_id = rt.room_type_id  -- LEFT JOIN Room เพื่อให้ประเภทที่ยังไม่มีห้องก็แสดง
      GROUP BY rt.room_type_id, rt.type_name, rt.capacity,  -- จัดกลุ่มตามประเภทห้อง
               rt.price_per_night, rt.breakfast_daily_rate  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
      ORDER BY rt.room_type_id  -- เรียงตามรหัสประเภท
    `);  // จบ query
    return rows;  // ส่งรายการกลับ
  }  // จบ method listRoomTypes

  async findAvailability({ checkIn, checkOut, guests }) {  // ค้นหาห้องว่างตามวันเข้า วันออก และจำนวนแขก
    const [rows] = await this.pool.execute(`/* BR-6 ค้นห้องว่างตามช่วงวัน (REQ-01) */  -- ยิง query ใหญ่คำนวณห้องว่างแต่ละประเภท
      SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,  -- รหัส ชื่อ และความจุของประเภทห้อง
             CAST(rt.price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน
             CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,  -- ราคาอาหารเช้า
             COUNT(r.room_id) AS totalRooms,  -- จำนวนห้องทั้งหมด
             COALESCE(reserved.reserved_rooms, 0) AS reservedRooms,  -- จำนวนห้องที่ถูกจองในช่วงนั้น (ไม่มีให้เป็น 0)
             COALESCE(closed.closed_rooms, 0) AS closedRooms,  -- จำนวนห้องที่ถูกปิด
             COALESCE(cleaning.cleaning_rooms, 0) AS cleaningRooms,  -- จำนวนห้องที่รอทำความสะอาด
             COALESCE(blocked.blocked_rooms, 0) AS blockedRooms  -- จำนวนห้องที่ใช้ไม่ได้ (ปิด หรือ รอทำความสะอาด ไม่นับซ้ำ)
      FROM RoomType rt  -- จากตาราง RoomType
      JOIN Room r ON r.room_type_id = rt.room_type_id  -- เชื่อมกับห้องจริงของแต่ละประเภท
      LEFT JOIN (  -- ตารางย่อย 1: นับห้องที่ถูกจอง
        SELECT br.room_type_id, COUNT(*) AS reserved_rooms  -- นับห้องในการจองตามประเภท
        FROM BookingRoom br  -- จาก BookingRoom
        JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking เพื่อดูวันที่และสถานะ
        WHERE b.check_in_date < ? AND b.check_out_date > ?  -- ช่วงวันที่การจองซ้อนทับกับช่วงที่ค้นหา
          AND (  -- และสถานะต้องเป็น
            (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- (เปิดวงเล็บเงื่อนไขสถานะ)
            OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')  -- รอจ่ายที่ยังไม่หมดเวลาถือห้อง
          )  -- หรือสถานะที่ยังมีผล
        GROUP BY br.room_type_id  -- (ปิดวงเล็บ)
      ) reserved ON reserved.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภทห้อง
      LEFT JOIN (  -- ตั้งชื่อว่า reserved แล้วเชื่อมตามประเภท
        SELECT room.room_type_id, COUNT(DISTINCT close_event.room_id) AS closed_rooms  -- ตารางย่อย 2: นับห้องที่ถูกปิด
        FROM RoomEvent close_event  -- นับห้องที่มีเหตุการณ์ปิด (ไม่นับซ้ำ)
        JOIN Room room ON room.room_id = close_event.room_id  -- จาก RoomEvent
        WHERE close_event.event_type = 'ROOM_CLOSED'  -- เชื่อมกับห้องเพื่อเอาประเภท
          AND COALESCE(close_event.effective_from, close_event.created_at) < ?  -- เฉพาะเหตุการณ์ ROOM_CLOSED
          AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > ?  -- ที่เริ่มปิดก่อนวันออก
          AND NOT EXISTS (  -- และยังไม่หมดช่วงปิดก่อนวันเข้า
            SELECT 1  -- และยังไม่มี
            FROM RoomEvent reopen  -- (เลือกแถวใดก็ได้)
            WHERE reopen.related_event_id = close_event.room_event_id  -- จากเหตุการณ์เปิดห้อง
              AND reopen.event_type = 'ROOM_REOPENED'  -- ที่อ้างอิงการปิดนี้
              AND COALESCE(reopen.effective_from, reopen.created_at) <= ?  -- ประเภท ROOM_REOPENED
          )  -- ที่มีผลก่อนหรือตรงวันเข้า
        GROUP BY room.room_type_id  -- (ปิดวงเล็บ NOT EXISTS)
      ) closed ON closed.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภท
      LEFT JOIN (  -- ตั้งชื่อว่า closed แล้วเชื่อม
        SELECT room.room_type_id, COUNT(DISTINCT queued.room_id) AS cleaning_rooms  -- ตารางย่อย 3: นับห้องที่รอทำความสะอาด
        FROM RoomEvent queued  -- นับห้องที่อยู่ในคิว (ไม่นับซ้ำ)
        JOIN Room room ON room.room_id = queued.room_id  -- จาก RoomEvent
        WHERE queued.event_type = 'CLEANING_QUEUED'  -- เชื่อมกับห้อง
          AND NOT EXISTS (  -- เฉพาะเหตุการณ์ CLEANING_QUEUED
            SELECT 1 FROM RoomEvent done  -- ที่ยังไม่มี
            WHERE done.related_event_id = queued.room_event_id  -- เหตุการณ์ทำความสะอาด
              AND done.event_type = 'CLEANING_COMPLETED'  -- ที่อ้างอิงคิวนี้
          )  -- และเป็น CLEANING_COMPLETED
        GROUP BY room.room_type_id  -- (ปิดวงเล็บ)
      ) cleaning ON cleaning.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภท
      LEFT JOIN (  -- ตั้งชื่อว่า cleaning แล้วเชื่อม
        SELECT blocked_items.room_type_id, COUNT(DISTINCT blocked_items.room_id) AS blocked_rooms  -- ตารางย่อย 4: รวมห้องที่ใช้ไม่ได้ทั้งหมด (นับห้องเดียวครั้งเดียว)
        FROM (  -- จากผลรวมของ 2 ชุดข้อมูลด้านล่าง
          SELECT room.room_type_id, close_event.room_id  -- ชุดแรก: ห้องที่ถูกปิด
          FROM RoomEvent close_event  -- จาก RoomEvent
          JOIN Room room ON room.room_id = close_event.room_id  -- เชื่อมกับห้อง
          WHERE close_event.event_type = 'ROOM_CLOSED'  -- เฉพาะ ROOM_CLOSED
            AND COALESCE(close_event.effective_from, close_event.created_at) < ?  -- ที่เริ่มปิดก่อนวันออก
            AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > ?  -- และยังไม่หมดช่วงปิด
            AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
              SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
              WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
                AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
                AND COALESCE(reopen.effective_from, reopen.created_at) <= ?  -- ที่มีผลก่อนหรือตรงวันเข้า
            )  -- (ปิดวงเล็บ)
          UNION  -- รวมกับ (UNION ตัดแถวซ้ำ)
          SELECT room.room_type_id, queued.room_id  -- ชุดที่สอง: ห้องที่รอทำความสะอาด
          FROM RoomEvent queued  -- จาก RoomEvent
          JOIN Room room ON room.room_id = queued.room_id  -- เชื่อมกับห้อง
          WHERE queued.event_type = 'CLEANING_QUEUED'  -- เฉพาะ CLEANING_QUEUED
            AND NOT EXISTS (  -- ที่ยังไม่มี
              SELECT 1 FROM RoomEvent done  -- เหตุการณ์ทำความสะอาด
              WHERE done.related_event_id = queued.room_event_id  -- ที่อ้างอิงคิวนี้
                AND done.event_type = 'CLEANING_COMPLETED'  -- และเสร็จแล้ว
            )  -- (ปิดวงเล็บ)
        ) blocked_items  -- ตั้งชื่อชุดรวมว่า blocked_items
        GROUP BY blocked_items.room_type_id  -- จัดกลุ่มตามประเภท
      ) blocked ON blocked.room_type_id = rt.room_type_id  -- ตั้งชื่อว่า blocked แล้วเชื่อม
      WHERE (? IS NULL OR rt.capacity >= ?)  -- ถ้าไม่ระบุจำนวนแขกให้แสดงทุกประเภท ไม่งั้นเอาที่พักได้พอ
      GROUP BY rt.room_type_id, rt.type_name, rt.capacity, rt.price_per_night,  -- จัดกลุ่มตามประเภทห้อง
               rt.breakfast_daily_rate, reserved.reserved_rooms, closed.closed_rooms,  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
               cleaning.cleaning_rooms, blocked.blocked_rooms  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
      ORDER BY rt.room_type_id  -- เรียงตามรหัสประเภท
    `, [checkOut, checkIn, checkOut, checkIn, checkIn,  // ค่าที่แทน ? ตามลำดับ: วันออก วันเข้า วันออก วันเข้า วันเข้า
      checkOut, checkIn, checkIn, guests, guests]);  // วันออก วันเข้า วันเข้า จำนวนแขก จำนวนแขก
    return rows;  // ส่งผลกลับ (service จะคำนวณห้องว่างต่อ)
  }  // จบ method findAvailability

  async listStaffRooms({ status, roomTypeId, limit, offset }) {  // ดึงรายการห้องสำหรับพนักงาน (กรองตามสถานะ/ประเภท และแบ่งหน้า)
    const conditions = [];  // เก็บเงื่อนไข WHERE
    const values = [];  // เก็บค่าที่แทน ?
    if (status) {  // ถ้ากรองตามสถานะ
      conditions.push("r.current_status = ?");  // เพิ่มเงื่อนไขสถานะห้อง
      values.push(status);  // ใส่ค่าสถานะ
    }  // จบเงื่อนไข
    if (roomTypeId !== null) {  // ถ้ากรองตามประเภทห้อง
      conditions.push("r.room_type_id = ?");  // เพิ่มเงื่อนไขประเภท
      values.push(roomTypeId);  // ใส่รหัสประเภท
    }  // จบเงื่อนไข
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";  // รวมเงื่อนไขเป็น WHERE (ถ้ามี)
    values.push(limit, offset);  // เพิ่มค่า LIMIT และ OFFSET ต่อท้าย
    const [rows] = await this.pool.execute(`/* BR-3 รหัสห้องในหน้าสถานะห้อง (REQ-01) */ /* BR-4 หน้าสถานะห้องของต้อนรับ (REQ-01) */  -- ยิง query
      SELECT r.room_id AS id, r.room_code AS code, r.current_status AS status,  -- รหัส เลขห้อง และสถานะ
             r.status_version AS statusVersion, r.area, r.updated_at AS updatedAt,  -- เวอร์ชันสถานะ พื้นที่ และเวลาแก้ไข
             rt.room_type_id AS roomTypeId, rt.type_name AS roomTypeName,  -- รหัสและชื่อประเภทห้อง
             rt.capacity  -- ความจุ
      FROM Room r JOIN RoomType rt ON rt.room_type_id = r.room_type_id  -- จาก Room เชื่อมกับ RoomType
      ${where}  -- ใส่เงื่อนไข WHERE ที่สร้างไว้
      ORDER BY r.room_code LIMIT ? OFFSET ?  -- เรียงตามเลขห้องและแบ่งหน้า
    `, values);  // ส่งค่าทั้งหมดเข้าไป
    return rows;  // ส่งรายการกลับ
  }  // จบ method listStaffRooms

  async summarizeStaffRooms({ roomTypeId, today }) {  // สรุปจำนวนห้องตามสถานะสำหรับหน้าพนักงาน
    const roomTypeClause = roomTypeId === null ? "" : "WHERE room_type_id = ?";  // ถ้ากรองประเภทให้ใส่ WHERE
    const roomTypeValues = roomTypeId === null ? [] : [roomTypeId];  // ค่าสำหรับเงื่อนไขประเภท
    const [[roomCounts]] = await this.pool.execute(`  -- นับห้องตามสถานะปัจจุบัน
      SELECT  -- เลือก
        COALESCE(SUM(current_status = 'AVAILABLE'), 0) AS available,  -- ห้องว่าง
        COALESCE(SUM(current_status = 'OCCUPIED'), 0) AS occupied,  -- ห้องมีแขกพัก
        COALESCE(SUM(current_status = 'NEEDS_CLEANING'), 0) AS cleaning,  -- ห้องรอทำความสะอาด
        COALESCE(SUM(current_status = 'OUT_OF_SERVICE'), 0) AS outOfService  -- ห้องปิดซ่อม
      FROM Room ${roomTypeClause}  -- จาก Room (กรองประเภทถ้ามี)
    `, roomTypeValues);  // ส่งค่าเข้าไป
    const bookingTypeClause = roomTypeId === null ? "" : "AND br.room_type_id = ?";  // เงื่อนไขประเภทสำหรับ query การจอง
    const [[bookingCounts]] = await this.pool.execute(`  -- นับห้องที่ถูกจองไว้วันนี้แต่แขกยังไม่เข้า
      SELECT COUNT(*) AS booked  -- นับจำนวน
      FROM BookingRoom br  -- จาก BookingRoom
      JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อมกับ Booking
      WHERE b.check_in_date <= ? AND b.check_out_date > ?  -- ช่วงพักครอบคลุมวันนี้
        AND b.status IN ('CONFIRMED', 'LATE_ARRIVAL')  -- สถานะยืนยันแล้วหรือแจ้งมาสาย
        ${bookingTypeClause}  -- กรองประเภทถ้ามี
    `, [today, today, ...roomTypeValues]);  // ส่งวันนี้ 2 ครั้งและประเภท
    const booked = Number(bookingCounts.booked);  // จำนวนห้องที่ถูกจอง
    return {  // ส่งผลสรุปกลับ
      available: Math.max(0, Number(roomCounts.available) - booked),  // ว่างจริง = ห้องว่าง − ห้องที่ถูกจองไว้ (ไม่ต่ำกว่า 0)
      booked,  // ถูกจอง
      occupied: Number(roomCounts.occupied),  // มีแขกพัก
      cleaning: Number(roomCounts.cleaning),  // รอทำความสะอาด
      outOfService: Number(roomCounts.outOfService)  // ปิดซ่อม
    };  // จบ object
  }  // จบ method summarizeStaffRooms

  async findStaffRoomById(roomId) {  // อ่านห้องตามรหัส
    const [rows] = await this.pool.execute(`  -- ยิง query
      SELECT room_id AS id, room_code AS code, current_status AS status,  -- รหัส เลขห้อง และสถานะ
             status_version AS statusVersion, area  -- เวอร์ชันสถานะ และพื้นที่
      FROM Room WHERE room_id = ?  -- จาก Room ตามรหัส
    `, [roomId]);  // ส่งรหัสเข้าไป
    return rows[0] ?? null;  // เจอส่งแถว ไม่เจอส่ง null
  }  // จบ method findStaffRoomById

  async updateRoomStatus({ roomId, status, expectedVersion, reason, actorId, actorRole }) {  // พนักงานเปลี่ยนสถานะห้อง
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const [beforeRows] = await connection.execute(`  -- อ่านห้องก่อนแก้
        SELECT room_id AS id, room_code AS code, current_status AS status,  -- รหัส เลขห้อง และสถานะ
               status_version AS statusVersion, area  -- เวอร์ชันสถานะ และพื้นที่
        FROM Room WHERE room_id = ? FOR UPDATE  -- ตามรหัส และล็อกแถว
      `, [roomId]);  // ส่งรหัสเข้าไป
      const before = beforeRows[0];  // ข้อมูลก่อนแก้
      if (!before) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");  // ไม่พบห้อง → 404
      if (Number(before.statusVersion) !== expectedVersion) {  // ถ้าเวอร์ชันไม่ตรงกับที่ผู้ใช้เห็น (มีคนแก้ก่อน)
        throw new ApiError(409, "ROOM_VERSION_CONFLICT", "Room was changed by another request");  // ตอบ 409
      }  // จบเงื่อนไข
      if (!isRoomTransitionAllowed(actorRole, before.status, status)) {  // ถ้าตำแหน่งนี้ไม่มีสิทธิ์เปลี่ยนจากสถานะเดิมไปสถานะใหม่
        throw new ApiError(403, "ROOM_TRANSITION_FORBIDDEN", "Your role cannot perform this room transition");  // ตอบ 403
      }  // จบเงื่อนไข
      await connection.execute(`  -- อัปเดตสถานะห้อง
        UPDATE Room  -- ตาราง Room
        SET current_status = ?, status_reason = ?, status_changed_by = ?,  -- ตั้งสถานะ เหตุผล และผู้เปลี่ยน
            status_changed_at = CURRENT_TIMESTAMP, status_version = status_version + 1  -- เวลาที่เปลี่ยน และเพิ่มเวอร์ชันขึ้น 1
        WHERE room_id = ?  -- ตามรหัสห้อง
      `, [status, reason, actorId, roomId]);  // ค่าที่แทน ?
      const [afterRows] = await connection.execute(`  -- อ่านห้องหลังแก้
        SELECT room_id AS id, room_code AS code, current_status AS status,  -- รหัส เลขห้อง และสถานะ
               status_version AS statusVersion, area, updated_at AS updatedAt  -- เวอร์ชัน พื้นที่ และเวลาแก้ไข
        FROM Room WHERE room_id = ?  -- ตามรหัส
      `, [roomId]);  // ส่งรหัสเข้าไป
      const after = afterRows[0];  // ข้อมูลหลังแก้
      await writeAudit(connection, {  // บันทึกประวัติการเปลี่ยนสถานะ
        entityType: "Room",  // ประเภทข้อมูล
        entityId: roomId,  // รหัสห้อง
        action: "STATUS_CHANGED",  // ชื่อการกระทำ
        actor: { type: "employee", id: actorId },  // พนักงานที่เปลี่ยน
        before,  // ข้อมูลก่อน
        after,  // ข้อมูลหลัง
        reason  // เหตุผล
      });  // จบ writeAudit
      await connection.commit();  // ยืนยัน transaction
      return after;  // ส่งข้อมูลหลังแก้กลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ method updateRoomStatus

  async createRoomType(data, actorId) {  // สร้างประเภทห้องใหม่
    return this.#catalogTransaction(async (connection) => {  // ทำงานใน transaction ของแคตตาล็อก
      const [result] = await connection.execute(`  -- เพิ่มประเภทห้อง
        INSERT INTO RoomType (type_name, capacity, price_per_night, breakfast_daily_rate)  -- ชื่อ ความจุ ราคาต่อคืน ราคาอาหารเช้า
        VALUES (?, ?, ?, ?)  -- ค่าทั้ง 4 ช่อง
      `, [data.name, data.capacity, data.pricePerNight, data.breakfastDailyRate]);  // ค่าที่แทน ?
      const record = await this.#roomTypeById(connection, result.insertId);  // อ่านประเภทที่สร้าง
      await this.#auditCatalog(connection, "RoomType", result.insertId, "CATALOG_CREATED", actorId, null, record);  // บันทึกประวัติการสร้าง
      return record;  // ส่งกลับ
    });  // จบ transaction
  }  // จบ method createRoomType

  async updateRoomType(roomTypeId, data, actorId) {  // แก้ไขประเภทห้อง
    return this.#catalogTransaction(async (connection) => {  // ทำงานใน transaction
      const before = await this.#roomTypeById(connection, roomTypeId, true);  // อ่านข้อมูลเดิมพร้อมล็อก
      if (!before) throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");  // ไม่พบ → 404
      await connection.execute(`  -- อัปเดตประเภทห้อง
        UPDATE RoomType SET type_name = ?, capacity = ?, price_per_night = ?, breakfast_daily_rate = ?  -- ตั้งชื่อ ความจุ ราคาต่อคืน ราคาอาหารเช้า
        WHERE room_type_id = ?  -- ตามรหัสประเภท
      `, [data.name, data.capacity, data.pricePerNight, data.breakfastDailyRate, roomTypeId]);  // ค่าที่แทน ?
      const after = await this.#roomTypeById(connection, roomTypeId);  // อ่านข้อมูลหลังแก้
      await this.#auditCatalog(connection, "RoomType", roomTypeId, "CATALOG_UPDATED", actorId, before, after);  // บันทึกประวัติการแก้ไข
      return after;  // ส่งกลับ
    });  // จบ transaction
  }  // จบ method updateRoomType

  async deleteRoomType(roomTypeId, actorId) {  // ลบประเภทห้อง พร้อมห้องที่อยู่ใต้ประเภทนี้
    return this.#catalogTransaction(async (connection) => {  // ทำงานใน transaction
      const before = await this.#roomTypeById(connection, roomTypeId, true);  // อ่านข้อมูลเดิมพร้อมล็อก
      if (!before) throw new ApiError(404, "ROOM_TYPE_NOT_FOUND", "Room type was not found");  // ไม่พบ → 404
      const [[usage]] = await connection.execute(`  -- นับการจองและการจัดห้องที่อ้างถึง
        SELECT
          (SELECT COUNT(*) FROM BookingRoom br WHERE br.room_type_id = ?) AS bookingCount,  -- จำนวนรายการจองของประเภทนี้
          (SELECT COUNT(*) FROM RoomAssignment ra JOIN Room r ON r.room_id = ra.room_id
            WHERE r.room_type_id = ?) AS assignmentCount  -- จำนวนการจัดห้องของห้องในประเภทนี้
      `, [roomTypeId, roomTypeId]);  // ค่าที่แทน ?
      if (Number(usage.bookingCount) > 0 || Number(usage.assignmentCount) > 0) {  // ถ้าเคยมีการจองหรือจัดห้อง
        throw new ApiError(409, "ROOM_TYPE_IN_USE", "Room type has bookings and cannot be deleted");  // ตอบ 409 ลบไม่ได้ (เก็บประวัติการจองไว้)
      }  // จบเงื่อนไข
      await connection.execute(`  -- ลบประวัติสถานะของห้องในประเภทนี้
        DELETE re FROM RoomEvent re JOIN Room r ON r.room_id = re.room_id  -- RoomEvent อ้าง Room
        WHERE r.room_type_id = ?  -- เฉพาะห้องในประเภทนี้
      `, [roomTypeId]);  // ค่าที่แทน ?
      await connection.execute(`  -- ลบห้องทั้งหมดในประเภทนี้
        DELETE FROM Room WHERE room_type_id = ?  -- ตามรหัสประเภท
      `, [roomTypeId]);  // ค่าที่แทน ?
      await connection.execute(`  -- ลบประเภทห้อง
        DELETE FROM RoomType WHERE room_type_id = ?  -- ตามรหัสประเภท
      `, [roomTypeId]);  // ค่าที่แทน ?
      await this.#auditCatalog(connection, "RoomType", roomTypeId, "CATALOG_DELETED", actorId, before, null);  // บันทึกประวัติการลบ
      return before;  // ส่งข้อมูลที่ถูกลบกลับ
    });  // จบ transaction
  }  // จบ method deleteRoomType

  async createRoom(data, actorId) {  // สร้างห้องใหม่
    return this.#catalogTransaction(async (connection) => {  // ทำงานใน transaction
      const [result] = await connection.execute(`/* BR-1 ข้อมูลห้องในระบบ (REQ-01) */  -- เพิ่มห้อง
        INSERT INTO Room (room_type_id, room_code, current_status, area)  -- ประเภท เลขห้อง สถานะ และพื้นที่
        VALUES (?, ?, 'AVAILABLE', ?)  -- ห้องใหม่เริ่มเป็น AVAILABLE
      `, [data.roomTypeId, data.code, data.area]);  // ค่าที่แทน ?
      const record = await this.#roomById(connection, result.insertId);  // อ่านห้องที่สร้าง
      await this.#auditCatalog(connection, "Room", result.insertId, "CATALOG_CREATED", actorId, null, record);  // บันทึกประวัติการสร้าง
      return record;  // ส่งกลับ
    });  // จบ transaction
  }  // จบ method createRoom

  async updateRoomCatalog(roomId, data, actorId) {  // แก้ไขข้อมูลห้อง (ประเภท เลขห้อง พื้นที่)
    return this.#catalogTransaction(async (connection) => {  // ทำงานใน transaction
      const before = await this.#roomById(connection, roomId, true);  // อ่านห้องเดิมพร้อมล็อก
      if (!before) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");  // ไม่พบ → 404
      if (Number(before.statusVersion) !== data.expectedVersion) {  // ถ้าเวอร์ชันไม่ตรง
        throw new ApiError(409, "ROOM_VERSION_CONFLICT", "Room was changed by another request");  // ตอบ 409
      }  // จบเงื่อนไข
      if (Number(before.roomTypeId) !== data.roomTypeId) {  // ถ้าเปลี่ยนประเภทห้อง ต้องตรวจว่าไม่ชนการจองที่ยังมีผล
        const [assignments] = await connection.execute(`  -- หาการจัดห้องที่ชนกัน
          SELECT ra.assignment_id  -- เลือกรหัสการจัดห้อง
          FROM RoomAssignment ra  -- จาก RoomAssignment
          JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id  -- เชื่อม BookingRoom
          JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking
          WHERE ra.room_id = ?  -- ห้องนี้
            AND br.room_type_id <> ?  -- ถูกจองไว้เป็นประเภทอื่น (ไม่ตรงประเภทใหม่)
            AND (  -- และการจอง
              (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- รอจ่ายที่ยังไม่หมดเวลา
              OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','CHECKED_IN','LATE_ARRIVAL')  -- หรือสถานะที่ยังมีผล
            )  -- (ปิดวงเล็บ)
            AND b.check_out_date >= CURRENT_DATE  -- และยังไม่ถึงวันออก
          LIMIT 1  -- เอาแค่ 1 แถว
          FOR UPDATE  -- ล็อกแถว
        `, [roomId, data.roomTypeId]);  // ค่าที่แทน ?
        if (assignments.length > 0) {  // ถ้าเจอการจองที่ชนกัน
          throw new ApiError(409, "ROOM_TYPE_ASSIGNMENT_CONFLICT", "Room type conflicts with an active assignment");  // ตอบ 409 เปลี่ยนประเภทไม่ได้
        }  // จบเงื่อนไข
      }  // จบการตรวจเปลี่ยนประเภท
      await connection.execute(`  -- อัปเดตห้อง
        UPDATE Room SET room_type_id = ?, room_code = ?, area = ?, status_version = status_version + 1  -- ตั้งประเภท เลขห้อง พื้นที่ และเพิ่มเวอร์ชัน
        WHERE room_id = ?  -- ตามรหัสห้อง
      `, [data.roomTypeId, data.code, data.area, roomId]);  // ค่าที่แทน ?
      const after = await this.#roomById(connection, roomId);  // อ่านข้อมูลหลังแก้
      await this.#auditCatalog(connection, "Room", roomId, "CATALOG_UPDATED", actorId, before, after);  // บันทึกประวัติการแก้ไข
      return after;  // ส่งกลับ
    });  // จบ transaction
  }  // จบ method updateRoomCatalog

  async #catalogTransaction(work) {  // ตัวช่วย transaction สำหรับแก้แคตตาล็อก
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const result = await work(connection);  // รันงาน
      await connection.commit();  // ยืนยัน
      return result;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      if (error?.code === "ER_DUP_ENTRY") {  // ถ้าข้อมูลซ้ำ (เช่นเลขห้องซ้ำ)
        throw new ApiError(409, "CATALOG_CONFLICT", "Catalog value already exists");  // ตอบ 409
      }  // จบเงื่อนไข
      if (error?.code === "ER_ROW_IS_REFERENCED_2") {  // ถ้ายังมีตารางอื่นอ้างถึงอยู่ (Foreign Key)
        throw new ApiError(409, "ROOM_TYPE_IN_USE", "Record is still referenced and cannot be deleted");  // ตอบ 409
      }  // จบเงื่อนไข
      if (error?.code === "ER_NO_REFERENCED_ROW_2") {  // ถ้าอ้างอิงประเภทห้องที่ไม่มีอยู่ (Foreign Key)
        throw new ApiError(400, "VALIDATION_ERROR", "Referenced room type does not exist");  // ตอบ 400
      }  // จบเงื่อนไข
      throw error;  // error อื่นส่งต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ #catalogTransaction

  async #roomTypeById(executor, id, lock = false) {  // อ่านประเภทห้องตามรหัส (lock = true จะล็อกแถว)
    const [rows] = await executor.execute(`  -- ยิง query
      SELECT room_type_id AS id, type_name AS name, capacity,  -- รหัส ชื่อ และความจุ
             CAST(price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน
             CAST(breakfast_daily_rate AS CHAR) AS breakfastDailyRate  -- ราคาอาหารเช้า
      FROM RoomType WHERE room_type_id = ? ${lock ? "FOR UPDATE" : ""}  -- ตามรหัส ถ้า lock ให้ต่อท้าย FOR UPDATE
    `, [id]);  // ส่งรหัสเข้าไป
    return rows[0] ?? null;  // เจอส่งแถว ไม่เจอส่ง null
  }  // จบ #roomTypeById

  async #roomById(executor, id, lock = false) {  // อ่านห้องตามรหัส (lock = true จะล็อกแถว)
    const [rows] = await executor.execute(`  -- ยิง query
      SELECT room_id AS id, room_type_id AS roomTypeId, room_code AS code,  -- รหัส ประเภท และเลขห้อง
             current_status AS status, status_version AS statusVersion, area  -- สถานะ เวอร์ชัน และพื้นที่
      FROM Room WHERE room_id = ? ${lock ? "FOR UPDATE" : ""}  -- ตามรหัส ถ้า lock ให้ต่อท้าย FOR UPDATE
    `, [id]);  // ส่งรหัสเข้าไป
    return rows[0] ?? null;  // เจอส่งแถว ไม่เจอส่ง null
  }  // จบ #roomById

  async #auditCatalog(connection, entityType, entityId, action, actorId, before, after) {  // ตัวช่วยบันทึก Audit ของแคตตาล็อก
    await writeAudit(connection, {  // เรียก writeAudit
      entityType,  // ประเภทข้อมูล
      entityId,  // รหัสข้อมูล
      action,  // ชื่อการกระทำ
      actor: { type: "employee", id: actorId },  // พนักงานที่ทำ
      before,  // ข้อมูลก่อน
      after  // ข้อมูลหลัง
    });  // จบ writeAudit
  }  // จบ #auditCatalog
}  // จบคลาส RoomsRepository
