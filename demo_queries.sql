-- ============================================================
-- TKC Hotel: Query จริงจากระบบ สำหรับ Demo
-- ทุก query คัดลอกจาก api/modules/*/repository.js ทุกตัวอักษร
-- เปลี่ยนแค่ ? เป็นตัวแปร @... (LIMIT/OFFSET ใส่เป็นตัวเลข เพราะ MySQL ไม่รับตัวแปรตรงนั้น)
-- วิธีใช้: รันส่วน SET ด้านล่างก่อน 1 ครั้ง แล้วค่อยรันทีละ query
-- ============================================================

USE tkc_hotel_dev;  -- ฐานข้อมูลที่เว็บใช้ (DB_NAME ใน .env)

SET @booking_id   = (SELECT MAX(booking_id) FROM Booking);                         -- ใบจองล่าสุด
SET @customer_id  = (SELECT customer_id FROM Booking WHERE booking_id = @booking_id); -- เจ้าของใบจองนั้น
SET @booking_code = (SELECT booking_code FROM Booking WHERE booking_id = @booking_id);
SET @check_in     = '2026-12-01';  -- วันเข้าที่จะค้น
SET @check_out    = '2026-12-03';  -- วันออกที่จะค้น
SET @guests       = 2;             -- จำนวนแขก
SET @room_type_id = 1;             -- ประเภทห้องที่จะตรวจ
SET @tour_from    = CURDATE();
SET @tour_to      = DATE_ADD(CURDATE(), INTERVAL 7 DAY);
SELECT @booking_id, @customer_id, @booking_code;  -- ดูว่าตัวแปรได้ค่าอะไร

-- [1] ดึงประเภทห้องทั้งหมดพร้อมราคาและจำนวนห้อง
-- โค้ดจริง: api/modules/rooms/repository.js บรรทัด 11
/* BR-2 หน้าแสดงประเภทห้อง (REQ-01) */
-- ยิง query (ไม่มีพารามิเตอร์)
SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,  -- รหัส ชื่อ และจำนวนคนที่พักได้
       CAST(rt.price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน (แปลงเป็นข้อความกันทศนิยมเพี้ยน)
       CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,  -- ราคาอาหารเช้าต่อวัน
       COUNT(r.room_id) AS totalRooms  -- นับจำนวนห้องของประเภทนี้
FROM RoomType rt  -- จากตาราง RoomType
LEFT JOIN Room r ON r.room_type_id = rt.room_type_id  -- LEFT JOIN Room เพื่อให้ประเภทที่ยังไม่มีห้องก็แสดง
GROUP BY rt.room_type_id, rt.type_name, rt.capacity,  -- จัดกลุ่มตามประเภทห้อง
         rt.price_per_night, rt.breakfast_daily_rate  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
ORDER BY rt.room_type_id;  -- เรียงตามรหัสประเภท

-- [2] ค้นห้องว่างแต่ละประเภทตามช่วงวัน
-- โค้ดจริง: api/modules/rooms/repository.js บรรทัด 26
/* BR-6 ค้นห้องว่างตามช่วงวัน (REQ-01) */
-- ยิง query ใหญ่คำนวณห้องว่างแต่ละประเภท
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
  WHERE b.check_in_date < @check_out AND b.check_out_date > @check_in  -- ช่วงวันที่การจองซ้อนทับกับช่วงที่ค้นหา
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
    AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- เฉพาะเหตุการณ์ ROOM_CLOSED
    AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- ที่เริ่มปิดก่อนวันออก
    AND NOT EXISTS (  -- และยังไม่หมดช่วงปิดก่อนวันเข้า
      SELECT 1  -- และยังไม่มี
      FROM RoomEvent reopen  -- (เลือกแถวใดก็ได้)
      WHERE reopen.related_event_id = close_event.room_event_id  -- จากเหตุการณ์เปิดห้อง
        AND reopen.event_type = 'ROOM_REOPENED'  -- ที่อ้างอิงการปิดนี้
        AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ประเภท ROOM_REOPENED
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
      AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- ที่เริ่มปิดก่อนวันออก
      AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- และยังไม่หมดช่วงปิด
      AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
        SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
        WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
          AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
          AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ที่มีผลก่อนหรือตรงวันเข้า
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
WHERE (@guests IS NULL OR rt.capacity >= @guests)  -- ถ้าไม่ระบุจำนวนแขกให้แสดงทุกประเภท ไม่งั้นเอาที่พักได้พอ
GROUP BY rt.room_type_id, rt.type_name, rt.capacity, rt.price_per_night,  -- จัดกลุ่มตามประเภทห้อง
         rt.breakfast_daily_rate, reserved.reserved_rooms, closed.closed_rooms,  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
         cleaning.cleaning_rooms, blocked.blocked_rooms  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
ORDER BY rt.room_type_id;  -- เรียงตามรหัสประเภท

-- [3] นับห้องทั้งหมด / ถูกจอง / ใช้ไม่ได้ ก่อนยอมให้จอง
-- โค้ดจริง: api/modules/bookings/repository.js บรรทัด 899
/* BR-12 ระบบกันจองทับซ้อน (REQ-01) */
-- นับห้องในประเภทนี้
SELECT  -- เลือก 3 ค่า
  (SELECT COUNT(*) FROM Room WHERE room_type_id = @room_type_id) AS totalRooms,  -- [A] จำนวนห้องจริงทั้งหมดในประเภทนี้
  (SELECT COUNT(*)  -- [B] จำนวนห้องที่ถูกจองในช่วงวันซ้อนกัน
   FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id  -- จาก BookingRoom เชื่อม Booking
   WHERE br.room_type_id = @room_type_id  -- ประเภทนี้
     AND b.check_in_date < @check_out AND b.check_out_date > @check_in  -- ช่วงวันที่ทับกัน
     AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- รอจ่ายที่ยังไม่หมดเวลา
          OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL'))) AS reservedRooms,  -- หรือสถานะที่ยังมีผล
  (SELECT COUNT(DISTINCT blocked.room_id)  -- [C] จำนวนห้องที่ใช้ไม่ได้ (ไม่นับซ้ำ)
   FROM (  -- จากผลรวมของ 2 ชุด
     SELECT close_event.room_id  -- C1: ห้องที่ถูกปิด
     FROM RoomEvent close_event  -- จาก RoomEvent
     WHERE close_event.event_type = 'ROOM_CLOSED'  -- เฉพาะ ROOM_CLOSED
       AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- เริ่มปิดก่อนวันออก
       AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- ยังไม่หมดช่วงปิดก่อนวันเข้า
       AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
         SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
         WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
           AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
           AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ที่มีผลก่อนหรือตรงวันเข้า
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
   WHERE blocked_room.room_type_id = @room_type_id) AS blockedRooms;  -- เฉพาะประเภทนี้

-- [4] รายการการจองของลูกค้า 1 คน
-- โค้ดจริง: api/modules/bookings/repository.js บรรทัด 380
/* BR-8 หน้าการจองของฉัน (REQ-03) */
-- ดึงรายการ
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
WHERE b.customer_id = @customer_id  -- ของลูกค้าคนนี้
ORDER BY b.created_at DESC, b.booking_id DESC  -- เรียงล่าสุดก่อน
LIMIT 10 OFFSET 0;  -- แบ่งหน้า

-- [5] ยอดที่จ่ายแล้วของใบจอง (มัดจำ/ยอดคงเหลือ)
-- โค้ดจริง: api/modules/bookings/repository.js บรรทัด 494
/* BR-16 มัดจำและยอดคงเหลือ (REQ-05) */
-- ชุด 5: ยอดที่จ่ายแล้ว
SELECT COALESCE(SUM(CASE  -- รวมแบบมีเงื่อนไข
         WHEN direction = 'IN' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN amount  -- เงินเข้าที่ยอมรับแล้ว บวก
         WHEN direction = 'OUT' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN -amount  -- เงินออกที่ยอมรับแล้ว ลบ
         ELSE 0 END), 0) AS paid  -- อย่างอื่นเป็น 0
FROM Payment WHERE booking_id = @booking_id;  -- ของการจองนี้

-- [6] บริการเสริมในใบจอง
-- โค้ดจริง: api/modules/bookings/repository.js บรรทัด 458
/* BR-18 รายการบริการในใบจอง (REQ-08) */
-- ชุด 3: บริการเสริม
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
WHERE bs.booking_id = @booking_id AND su.status = 'ACTIVE'  -- ของการจองนี้ ที่ยังใช้งาน
ORDER BY bs.booking_service_id, su.usage_date, su.booking_room_id;  -- เรียงตามบริการ วันที่ ห้อง

-- [7] โปรโมชันที่ลดทีละชั้นในใบจอง
-- โค้ดจริง: api/modules/bookings/repository.js บรรทัด 484
/* BR-55 ส่วนลดติดอยู่กับใบจอง (REQ-04) */
-- ชุด 4: โปรโมชันที่ใช้
SELECT bp.sequence_no AS sequence, p.code,  -- ลำดับ และโค้ด
       CAST(bp.percent_snapshot AS CHAR) AS percent,  -- เปอร์เซ็นต์
       CAST(bp.base_amount_before AS CHAR) AS baseBefore,  -- ยอดก่อนลด
       CAST(bp.discount_amount AS CHAR) AS discountAmount,  -- ส่วนลด
       CAST(bp.base_amount_after AS CHAR) AS baseAfter  -- ยอดหลังลด
FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id  -- จาก BookingPromotion เชื่อม Promotion
WHERE bp.booking_id = @booking_id ORDER BY bp.sequence_no;  -- ของการจองนี้ เรียงตามลำดับ

-- [8] บริการเสริมที่ลูกค้าเลือกได้
-- โค้ดจริง: api/modules/services/repository.js บรรทัด 11
/* BR-17 หน้าเลือกบริการเสริม (REQ-08) */ / /* BR-41 สระว่ายน้ำรวมค่าห้อง ไม่คิดเงินเพิ่ม (REQ-08) */
-- ยิง query
SELECT service_id AS id, name, service_kind AS serviceKind, description,  -- รหัส ชื่อ ประเภท และรายละเอียด
       image_reference AS imageReference, schedule_json AS schedule,  -- รูป และตารางเวลา
       charge_unit AS chargeUnit, CAST(default_rate AS CHAR) AS defaultRate,  -- หน่วยคิดเงิน และราคาเริ่มต้น
       included_in_room AS includedInRoom  -- รวมอยู่ในค่าห้องหรือไม่
FROM Service  -- จากตาราง Service
WHERE active = TRUE AND visible = TRUE  -- เฉพาะที่เปิดใช้และแสดงผล
  AND service_kind NOT IN ('TOUR', 'ATTRACTION')  -- ไม่เอาทัวร์และสถานที่ท่องเที่ยว (มีโมดูลของตัวเอง)
ORDER BY service_id;  -- เรียงตามรหัส

-- [9] รอบทริปพร้อมที่นั่งคงเหลือ
-- โค้ดจริง: api/modules/tours/repository.js บรรทัด 11
/* BR-46 หน้าจองทริป (REQ-09) */ / /* BR-48 แสดงที่ว่างแต่ละรอบ (REQ-09) */
-- ดึงรอบทัวร์พร้อมจำนวนที่นั่งคงเหลือ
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
WHERE tr.tour_date BETWEEN @tour_from AND @tour_to AND tr.status = 'OPEN' AND s.active = TRUE AND s.visible = TRUE  -- ในช่วงวันที่ที่ขอ เฉพาะรอบเปิด และทัวร์ที่เปิดใช้และแสดงผล
ORDER BY tr.tour_date, tr.start_time, tr.tour_round_id;  -- เรียงตามวัน เวลา และรหัส

-- [10] ค้นใบจองด้วยรหัสจองตอน Check-in (ยอดค้างชำระ)
-- โค้ดจริง: api/modules/payments/repository.js บรรทัด 433
/* BR-14 ทุกการเข้าพักมีรหัสจอง (REQ-07) */
SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,  -- รหัส รหัสจอง สถานะ
           DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
           DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
           CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
           CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
           CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,  -- ยอดบริการ
           c.full_name AS customerName, c.phone AS customerPhone,  -- ชื่อและเบอร์ลูกค้า
           (SELECT COUNT(*) FROM BookingRoom br WHERE br.booking_id = b.booking_id) AS roomCount,  -- จำนวนห้อง
           CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าห้องแล้ว
             WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
               AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
               AND p.transaction_type <> 'SERVICE_PAYMENT'), 0) AS CHAR) AS roomPaid,  -- ไม่ใช่ค่าบริการ
           CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าบริการแล้ว
             WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
               AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
               AND p.transaction_type = 'SERVICE_PAYMENT'), 0) AS CHAR) AS servicePaid  -- เฉพาะค่าบริการ
    FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id  -- อ่านการจองด้วย SQL ส่วนต้นสำหรับปิดยอด
WHERE b.booking_code = @booking_code LIMIT 1;
